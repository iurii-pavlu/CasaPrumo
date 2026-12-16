import { and, eq, isNotNull, ne, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import type { LedgerDraft } from "@/features/finance/ledger-entry";
import { pnlTotals } from "@/features/finance/logic";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import {
  createLedgerEntry,
  deleteLedgerEntry,
  LedgerError,
  updateLedgerEntry,
  type SavedLedgerEntry,
} from "@/server/finance";
import { loadFinanceData } from "@/server/repositories/db/finance";
import { databaseUrl } from "../db/helpers";

// B-27a on a real PostgreSQL: the owner adds, changes and deletes a
// hand-typed ledger row. Each change writes one journal entry with the old and
// new values (and the reason); a refused change writes neither. P&L counts
// the rows in whole centavos.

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

async function personOf(tx: DbExecutor, role: "owner" | "other") {
  const [row] = await tx
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(
      and(
        role === "owner" ? eq(schema.users.role, "owner") : ne(schema.users.role, "owner"),
        eq(schema.users.status, "active"),
      ),
    )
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

const journal = (tx: DbExecutor) =>
  tx
    .select()
    .from(schema.auditEvents)
    .where(and(eq(schema.auditEvents.section, "finance"), eq(schema.auditEvents.entityType, "ledger_entry")));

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

async function anOrder(tx: DbExecutor) {
  const [order] = await tx
    .select({ number: schema.orders.number, cityId: schema.orders.cityId })
    .from(schema.orders)
    .limit(1);
  return { number: `#${String(order!.number).padStart(4, "0")}`, cityId: order!.cityId };
}

const rowOf = async (tx: DbExecutor, id: string) =>
  (await tx.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.id, id)))[0]!;

describe("ledger entries (B-27a)", () => {
  it("adds a row in whole centavos, journalled, and P&L counts it", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const before = await loadFinanceData(tx, at);
      const journalBefore = (await journal(tx)).length;

      const saved = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft() }, at),
      );
      const row = await rowOf(tx, saved.id);
      expect(row).toMatchObject({
        type: "expense",
        category: "consumables",
        amountCents: 18_055,
        date: "2026-12-07",
        method: "pix",
        description: "Cola e silicone",
        createdBy: owner,
        orderId: null,
        paymentId: null,
        payoutId: null,
      });
      expect(saved.version).toBe(at.toISOString());

      const after = await loadFinanceData(tx, at);
      const shown = after.ledger.find((e) => e.id === saved.id)!;
      expect(shown).toMatchObject({ amountCents: 18_055, note: "Cola e silicone", version: saved.version });
      expect(after.onServer).toBe(true);
      expect(pnlTotals(after.ledger).expenseCents - pnlTotals(before.ledger).expenseCents).toBe(18_055);
      expect(pnlTotals(after.ledger).profitCents - pnlTotals(before.ledger).profitCents).toBe(-18_055);

      const entries = await journal(tx);
      expect(entries).toHaveLength(journalBefore + 1);
      const entry = entries.at(-1)!;
      expect(entry).toMatchObject({ action: "create", actorId: owner, entityId: saved.id });
      expect(entry.summaryRu).toMatch(/^Операция добавлена: расход R\$ 180,55 от 07\.12\.2026 \(/);
    }));

  it("names the category when there is no note, in each language", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const saved = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft({ note: "  ", method: "boleto" }) }, at),
      );
      const row = await rowOf(tx, saved.id);
      expect(row.method).toBeNull();
      const shown = (await loadFinanceData(tx, at)).ledger.find((e) => e.id === saved.id)!;
      expect(shown.note).toBe("");
      expect(shown.method).toBe("boleto");
      expect(shown.description.ru).not.toBe(shown.description["pt-BR"]);
      expect(shown.description.ru).toBe(row.description);
    }));

  it("takes the city from the expense's order and refuses order income", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const order = await anOrder(tx);
      const saved = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft({ orderNumber: order.number }) }, at),
      );
      expect((await rowOf(tx, saved.id)).cityId).toBe(order.cityId);

      const income = draft({ type: "income", category: "services", orderNumber: order.number });
      const add = (d: LedgerDraft) =>
        code(
          journalled(tx, owner, (inner, audit) => createLedgerEntry(inner, audit, owner, { draft: d }, at)),
        );
      expect(await add(income)).toBe("INVALID");
      expect(await add(draft({ orderNumber: "#999999" }))).toBe("ORDER_NOT_FOUND");
      expect(await add(draft({ amount: "0" }))).toBe("INVALID");
      expect(await add(draft({ category: "payouts" }))).toBe("INVALID");
      expect(await add(draft({ date: "2026-12-09" }))).toBe("INVALID");
    }));

  it("warns about the same row added twice within two minutes", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const add = (when: Date, allowDuplicate = false) =>
        journalled(tx, owner, (inner, audit) =>
          createLedgerEntry(inner, audit, owner, { draft: draft(), allowDuplicate }, when),
        );
      await add(at);
      const journalBefore = (await journal(tx)).length;
      expect(await code(add(later(1)))).toBe("DUPLICATE");
      expect(await journal(tx)).toHaveLength(journalBefore);
      expect(await code(add(later(1), true))).toBe("saved");
      expect(await code(add(later(5)))).toBe("saved");
    }));

  it("changes a row with a reason, keeping before and after in the journal", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const created = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft() }, at),
      );
      const edit = (version: string, d: LedgerDraft, reason: string, when = later(10)) =>
        journalled(tx, owner, (inner, audit) =>
          updateLedgerEntry(inner, audit, owner, { id: created.id, version, draft: d, reason }, when),
        );

      expect(await code(edit(created.version, draft({ amount: "200" }), "no"))).toBe("INVALID");
      expect(await code(edit(created.version, draft(), "Conferido no recibo"))).toBe("UNCHANGED");
      expect(await code(edit("2026-01-01T00:00:00.000Z", draft({ amount: "200" }), "Valor do recibo"))).toBe(
        "STALE",
      );

      const journalBefore = (await journal(tx)).length;
      const saved: SavedLedgerEntry = await edit(
        created.version,
        draft({ amount: "200,00" }),
        "Valor do recibo",
      );
      expect(saved.version).toBe(later(10).toISOString());
      expect((await rowOf(tx, created.id)).amountCents).toBe(20_000);
      const entries = await journal(tx);
      expect(entries).toHaveLength(journalBefore + 1);
      const entry = entries.at(-1)!;
      expect(entry.action).toBe("update");
      expect(entry.diff).toMatchObject({
        before: { amountCents: 18_055 },
        after: { amountCents: 20_000 },
        reason: "Valor do recibo",
      });
      expect(entry.summaryRu).toContain("Причина: Valor do recibo");

      // The version the owner opened is now old.
      expect(await code(edit(created.version, draft({ amount: "210" }), "Valor do recibo"))).toBe("STALE");
    }));

  it("deletes a row softly with a reason; P&L and the screen drop it", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const before = pnlTotals((await loadFinanceData(tx, at)).ledger);
      const created = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft() }, at),
      );
      const remove = (reason: string) =>
        journalled(tx, owner, (inner, audit) =>
          deleteLedgerEntry(
            inner,
            audit,
            owner,
            { id: created.id, version: created.version, reason },
            later(3),
          ),
        );
      expect(await code(remove(""))).toBe("INVALID");
      await remove("Lançado em dobro");
      expect((await rowOf(tx, created.id)).deletedAt).toEqual(later(3));
      const data = await loadFinanceData(tx, at);
      expect(data.ledger.some((e) => e.id === created.id)).toBe(false);
      expect(pnlTotals(data.ledger)).toEqual(before);
      const entry = (await journal(tx)).at(-1)!;
      expect(entry).toMatchObject({ action: "delete", entityId: created.id });
      expect(entry.diff).toMatchObject({ reason: "Lançado em dobro", before: { amountCents: 18_055 } });
      expect(await code(remove("Lançado em dobro"))).toBe("NOT_FOUND");
    }));

  it("never changes rows booked by a payment or a payout", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const linked = await tx
        .select()
        .from(schema.ledgerEntries)
        .where(isNotNull(schema.ledgerEntries.paymentId))
        .limit(1);
      expect(linked).toHaveLength(1);
      const row = linked[0]!;
      const version = row.updatedAt.toISOString();
      const journalBefore = (await journal(tx)).length;
      expect(
        await code(
          journalled(tx, owner, (inner, audit) =>
            deleteLedgerEntry(inner, audit, owner, { id: row.id, version, reason: "Teste de bloqueio" }, at),
          ),
        ),
      ).toBe("LOCKED");
      expect(await journal(tx)).toHaveLength(journalBefore);
      const shown = (await loadFinanceData(tx, at)).ledger.find((e) => e.id === row.id)!;
      expect(shown.linked).toBe("payment");
    }));

  it("locks order income and payout rows that were not typed through the form", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const [order] = await tx.select({ id: schema.orders.id }).from(schema.orders).limit(1);
      const rows = await tx
        .insert(schema.ledgerEntries)
        .values([
          {
            type: "income",
            category: "services",
            amountCents: 50_000,
            date: "2026-12-05",
            method: "cash",
            description: "Pago em dinheiro",
            orderId: order!.id,
          },
          {
            type: "expense",
            category: "payouts",
            amountCents: 30_000,
            date: "2026-12-05",
            method: "pix",
            description: "Repasse",
          },
        ])
        .returning();
      const journalBefore = (await journal(tx)).length;
      for (const row of rows) {
        const version = row.updatedAt.toISOString();
        expect(
          await code(
            journalled(tx, owner, (inner, audit) =>
              updateLedgerEntry(
                inner,
                audit,
                owner,
                { id: row.id, version, draft: draft({ amount: "1,00" }), reason: "Teste de bloqueio" },
                at,
              ),
            ),
          ),
        ).toBe("LOCKED");
        expect(
          await code(
            journalled(tx, owner, (inner, audit) =>
              deleteLedgerEntry(
                inner,
                audit,
                owner,
                { id: row.id, version, reason: "Teste de bloqueio" },
                at,
              ),
            ),
          ),
        ).toBe("LOCKED");
      }
      expect(await journal(tx)).toHaveLength(journalBefore);
    }));

  it("keeps «transfer» only on a row that already has it", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      expect(
        await code(
          journalled(tx, owner, (inner, audit) =>
            createLedgerEntry(inner, audit, owner, { draft: draft({ method: "transfer" }) }, at),
          ),
        ),
      ).toBe("INVALID");
      const created = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft() }, at),
      );
      const edit = (id: string, version: string, d: LedgerDraft) =>
        code(
          journalled(tx, owner, (inner, audit) =>
            updateLedgerEntry(inner, audit, owner, { id, version, draft: d, reason: "Conferido" }, later(1)),
          ),
        );
      expect(await edit(created.id, created.version, draft({ method: "transfer" }))).toBe("INVALID");

      const [old] = await tx
        .insert(schema.ledgerEntries)
        .values({
          type: "expense",
          category: "consumables",
          amountCents: 10_000,
          date: "2026-12-01",
          method: "transfer",
          description: "TED",
        })
        .returning();
      expect(
        await edit(old!.id, old!.updatedAt.toISOString(), draft({ method: "transfer", date: "2026-12-01" })),
      ).toBe("saved");
    }));

  it("names the order as the system writes it and always moves the version on", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const order = await anOrder(tx);
      const typed = `#${Number(order.number.slice(1))}`;
      const created = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft({ orderNumber: typed }) }, at),
      );
      const edit = (version: string, d: LedgerDraft) =>
        journalled(tx, owner, (inner, audit) =>
          updateLedgerEntry(
            inner,
            audit,
            owner,
            { id: created.id, version, draft: d, reason: "Conferido" },
            at,
          ),
        );
      // The same order, typed with or without the leading zeros, is no change.
      expect(await code(edit(created.version, draft({ orderNumber: order.number })))).toBe("UNCHANGED");
      expect(await code(edit(created.version, draft({ orderNumber: typed })))).toBe("UNCHANGED");

      // A change in the same millisecond still makes the opened version old.
      const saved = await edit(created.version, draft({ orderNumber: typed, amount: "200" }));
      expect(saved.version).not.toBe(created.version);
      const entry = (await journal(tx)).at(-1)!;
      expect(entry.diff).toMatchObject({ before: { order: order.number }, after: { order: order.number } });
      expect(await code(edit(created.version, draft({ amount: "210" })))).toBe("STALE");
    }));

  it("lets only the active owner write", () =>
    seeded(async (tx) => {
      const other = await personOf(tx, "other");
      expect(
        await code(
          journalled(tx, other, (inner, audit) =>
            createLedgerEntry(inner, audit, other, { draft: draft() }, at),
          ),
        ),
      ).toBe("FORBIDDEN");
      expect(
        await code(
          journalled(tx, "not-a-uuid", (inner, audit) =>
            createLedgerEntry(inner, audit, "not-a-uuid", { draft: draft() }, at),
          ),
        ),
      ).toBe("FORBIDDEN");
    }));

  it("works for the app's database role under row-level security (B-11)", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      await tx.execute(sql`set local role casaprumo_app`);
      const created = await journalled(tx, owner, (inner, audit) =>
        createLedgerEntry(inner, audit, owner, { draft: draft() }, at),
      );
      const changed = await journalled(tx, owner, (inner, audit) =>
        updateLedgerEntry(
          inner,
          audit,
          owner,
          {
            id: created.id,
            version: created.version,
            draft: draft({ amount: "1,00" }),
            reason: "Valor do recibo",
          },
          later(1),
        ),
      );
      await journalled(tx, owner, (inner, audit) =>
        deleteLedgerEntry(
          inner,
          audit,
          owner,
          { id: created.id, version: changed.version, reason: "Lançado em dobro" },
          later(2),
        ),
      );
      await tx.execute(sql`reset role`);
      expect((await rowOf(tx, created.id)).deletedAt).toEqual(later(2));
    }));
});
