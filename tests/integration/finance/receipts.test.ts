import { and, eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import type { LedgerDraft } from "@/features/finance/ledger-entry";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { MemoryFileStorage } from "@/server/files";
import type { PreparedImage } from "@/server/files/images";
import {
  attachLedgerReceipt,
  createLedgerEntry,
  LedgerError,
  openLedgerReceipt,
  preparePdf,
  type PreparedReceipt,
} from "@/server/finance";
import { loadFinanceData } from "@/server/repositories/db/finance";
import { databaseUrl } from "../db/helpers";

// B-27b on a real PostgreSQL: the owner attaches a photo or a PDF to an
// expense, replaces it (the old file is kept, soft-deleted), and the owner and
// the accountant open it. Each attach writes one journal entry; a refused one
// writes nothing. The screen shows the row as having a receipt.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

async function seeded(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await seedDemo(tx);
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

async function ownerOf(tx: DbExecutor) {
  const [row] = await tx
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(eq(schema.users.role, "owner"), eq(schema.users.status, "active")))
    .limit(1);
  return row!.id;
}

const journalled = <T>(
  tx: DbExecutor,
  actorId: string,
  work: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
) =>
  withAudit(
    tx,
    auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
      actorType: "user",
      actorId,
      actorRole: "owner",
    }),
    work,
  );

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    return error instanceof LedgerError ? error.code : String(error);
  }
};

const at = new Date("2026-12-08T15:00:00Z");
const later = (minutes: number) => new Date(at.getTime() + minutes * 60_000);

const draft = (patch: Partial<LedgerDraft> = {}): LedgerDraft => ({
  type: "expense",
  category: "consumables",
  amount: "180,55",
  date: "2026-12-07",
  method: "pix",
  orderNumber: "",
  note: "Cola e silicone",
  ...patch,
});

/** A picture as `prepareImage` hands it over (the service never decodes it). */
const photo: PreparedImage = {
  bytes: Uint8Array.of(0x52, 0x49, 0x46, 0x46, 1, 2, 3),
  mime: "image/webp",
  width: 4,
  height: 3,
};
const pdf = preparePdf(new TextEncoder().encode("%PDF-1.4\n% receipt\n%%EOF\n"))!;

const receiptJournal = (tx: DbExecutor, entryId: string) =>
  tx
    .select({ summaryRu: schema.auditEvents.summaryRu, diff: schema.auditEvents.diff })
    .from(schema.auditEvents)
    .where(
      and(
        eq(schema.auditEvents.entityType, "ledger_entry"),
        eq(schema.auditEvents.entityId, entryId),
        sql`${schema.auditEvents.summaryRu} like 'Чек%'`,
      ),
    )
    .orderBy(schema.auditEvents.occurredAt);

const filesOf = (tx: DbExecutor, entryId: string) =>
  tx
    .select()
    .from(schema.files)
    .where(and(eq(schema.files.entityType, "ledger_entry"), eq(schema.files.entityId, entryId)))
    .orderBy(schema.files.createdAt);

describe("ledger receipts (B-27b)", () => {
  it("attaches a photo, replaces it with a PDF, keeps the old file and journals both", () =>
    seeded(async (tx) => {
      const storage = new MemoryFileStorage();
      const owner = await ownerOf(tx);
      const created = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft() }, at),
      );
      const attach = (version: string, receipt: PreparedReceipt, when: Date) =>
        journalled(tx, owner, (inner, audit) =>
          attachLedgerReceipt(inner, audit, storage, owner, { entryId: created.id, version, receipt }, when),
        );

      const first = await attach(created.version, photo, later(1));
      expect(first.id).toBe(created.id);
      expect(first.version).not.toBe(created.version);
      // The old version is now stale: a receipt attached elsewhere is never replaced unseen.
      expect(await code(attach(created.version, pdf, later(2)))).toBe("STALE");
      const second = await attach(first.version, pdf, later(3));

      const stored = await filesOf(tx, created.id);
      expect(stored.map((f) => [f.mime, f.exifStripped, f.deletedAt !== null])).toEqual([
        ["image/webp", true, true],
        ["application/pdf", false, false],
      ]);
      expect(stored[0]!.s3Key).toBe(`ledger/${created.id}/${first.fileId}.webp`);
      expect(stored[1]!.s3Key).toBe(`ledger/${created.id}/${second.fileId}.pdf`);
      expect(stored.every((f) => f.uploadedBy === owner)).toBe(true);
      expect(await storage.get(stored[0]!.s3Key)).toEqual(photo.bytes);
      expect(await storage.get(stored[1]!.s3Key)).toEqual(pdf.bytes);

      const [row] = await tx
        .select()
        .from(schema.ledgerEntries)
        .where(eq(schema.ledgerEntries.id, created.id));
      expect(row!.attachmentId).toBe(second.fileId);
      expect(row!.amountCents).toBe(18055);

      const journal = await receiptJournal(tx, created.id);
      expect(journal.map((e) => e.summaryRu)).toEqual([
        "Чек приложен (фото): расход R$ 180,55 от 07.12.2026 (Расходники)",
        "Чек заменён (PDF): расход R$ 180,55 от 07.12.2026 (Расходники)",
      ]);
      // The row's free text (it may hold a name) stays out of the journal's summary.
      expect(journal.some((e) => e.summaryRu.includes("Cola e silicone"))).toBe(false);
      expect(journal[1]!.diff).toMatchObject({
        before: { receiptFileId: first.fileId },
        after: { receiptFileId: second.fileId, mime: "application/pdf" },
      });

      const shown = (await loadFinanceData(tx, at)).ledger.find((e) => e.id === created.id)!;
      expect(shown.receipt).toBe(true);
    }));

  it("takes a receipt on a payout's row without touching its amount, and moves the version even in the same millisecond", () =>
    seeded(async (tx) => {
      const storage = new MemoryFileStorage();
      const owner = await ownerOf(tx);
      const created = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft({ category: "other", note: "Repasse" }) }, at),
      );
      const [payout] = await tx.select({ id: schema.payouts.id }).from(schema.payouts).limit(1);
      await tx
        .update(schema.ledgerEntries)
        // As the Выплаты tab books it: the payouts category, linked to its payout (a locked row).
        .set({ category: "payouts", payoutId: payout!.id })
        .where(eq(schema.ledgerEntries.id, created.id));
      const before = (
        await tx.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.id, created.id))
      )[0]!;

      // Attached in the very millisecond the row was saved: the version still moves on.
      const attached = await journalled(tx, owner, (inner, audit) =>
        attachLedgerReceipt(
          inner,
          audit,
          storage,
          owner,
          // The version the screen shows after the payout was booked on the row.
          { entryId: created.id, version: before.updatedAt.toISOString(), receipt: pdf },
          before.updatedAt,
        ),
      );
      expect(attached.version).not.toBe(before.updatedAt.toISOString());
      expect(new Date(attached.version).getTime()).toBe(before.updatedAt.getTime() + 1);

      const after = (
        await tx.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.id, created.id))
      )[0]!;
      expect(after.attachmentId).toBe(attached.fileId);
      // Only the receipt and the version change: never the amount, day, category or links.
      const money = (row: typeof after) => [
        row.type,
        row.category,
        row.amountCents,
        row.date,
        row.method,
        row.orderId,
        row.paymentId,
        row.payoutId,
        row.description,
        row.deletedAt,
      ];
      expect(money(after)).toEqual(money(before));
    }));

  it("refuses income, a missing row, a deleted row and someone who is not the owner", () =>
    seeded(async (tx) => {
      const storage = new MemoryFileStorage();
      const owner = await ownerOf(tx);
      const income = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(
          inner,
          audit,
          owner,
          { draft: draft({ type: "income", category: "measurementVisit", note: "Visita técnica" }) },
          at,
        ),
      );
      const attach = (actor: string, entryId: string, version: string) =>
        journalled(tx, actor, (inner, audit) =>
          attachLedgerReceipt(inner, audit, storage, actor, { entryId, version, receipt: photo }, later(1)),
        );
      expect(await code(attach(owner, income.id, income.version))).toBe("NO_RECEIPT");
      expect(await code(attach(owner, randomUUID(), income.version))).toBe("NOT_FOUND");
      expect(await code(attach(owner, "not-a-uuid", income.version))).toBe("NOT_FOUND");

      const expense = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft() }, at),
      );
      const [other] = await tx
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(and(sql`${schema.users.role} <> 'owner'`, eq(schema.users.status, "active")))
        .limit(1);
      expect(await code(attach(other!.id, expense.id, expense.version))).toBe("FORBIDDEN");

      await tx
        .update(schema.ledgerEntries)
        .set({ deletedAt: later(1) })
        .where(eq(schema.ledgerEntries.id, expense.id));
      expect(await code(attach(owner, expense.id, expense.version))).toBe("NOT_FOUND");

      expect(storage.files.size).toBe(0);
      expect(await filesOf(tx, expense.id)).toEqual([]);
      expect(await receiptJournal(tx, expense.id)).toEqual([]);
      expect(await receiptJournal(tx, income.id)).toEqual([]);
    }));

  it("opens the receipt for the owner and the accountant only, as the app's role under row security", () =>
    seeded(async (tx) => {
      const storage = new MemoryFileStorage();
      const owner = await ownerOf(tx);
      await tx.execute(sql`set local role casaprumo_app`);
      const created = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft() }, at),
      );
      const open = (role: "owner" | "accountant" | "manager" | "installer", entryId = created.id) =>
        openLedgerReceipt(tx, storage, { role, personId: role === "owner" ? owner : randomUUID() }, entryId);
      expect(await open("owner")).toBeNull(); // no receipt yet

      const attached = await journalled(tx, owner, (inner, audit) =>
        attachLedgerReceipt(
          inner,
          audit,
          storage,
          owner,
          { entryId: created.id, version: created.version, receipt: pdf },
          later(1),
        ),
      );
      expect(await open("owner")).toEqual({
        bytes: pdf.bytes,
        mime: "application/pdf",
        fileId: attached.fileId,
      });
      expect((await open("accountant"))?.fileId).toBe(attached.fileId);
      expect(await open("manager")).toBeNull();
      expect(await open("installer")).toBeNull();
      expect(await open("owner", randomUUID())).toBeNull();
      expect(await open("owner", "nope")).toBeNull();
    }));
});
