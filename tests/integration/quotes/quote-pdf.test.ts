import { TransactionRollbackError, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { auditContextFromRequest, type AuditContext, type DbExecutor } from "@/server/audit";
import { MemoryFileStorage } from "@/server/files";
import { QuoteError, QUOTE_RULES_KEY, saveQuoteDraft, TRAVEL_KEY, type QuoteInput } from "@/server/quotes";
import { issueQuotePdf, openClientQuotePdf, quoteLinkKey, type QuotePdfDeps } from "@/server/quotes/pdf";
import { pdfTextLines } from "@/server/quotes/pdf/testing";
import { databaseUrl } from "../db/helpers";

// B-16 on a real PostgreSQL: the PDF comes from the stored quote, the file is
// referenced by the quote, every PDF taken is journalled, and the client link
// opens only the quote's current, unexpired PDF.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const ownerDb = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const AT = new Date("2026-12-15T15:00:00Z"); // 12:00 in São Paulo
const DAY = 86_400_000;
const KEY = quoteLinkKey("integration-test-secret-that-is-long-enough-0123456789");
const BASE = "https://app.test.example";
const rules = {
  targetTicketCents: 75_000,
  highCeilingBp: 3_000,
  porcelainPerPointCents: 8_000,
  urgentBp: 2_500,
  validityDays: 7,
};

/** Runs `fn` in a transaction that is always rolled back, on emptied tables (the journal stays). */
async function rolledBack(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await ownerDb.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0].list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof QuoteError ? error.code : `other: ${(error as Error).message}`;
  }
  return undefined;
}

const context = (actorId: string): AuditContext =>
  auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
    actorType: "user",
    actorId,
    actorRole: "owner",
  });

async function fixture(tx: DbExecutor) {
  const one = async (query: ReturnType<typeof sql>) =>
    ((await tx.execute<{ id: string }>(query)).rows[0] as { id: string }).id;
  const user = (name: string, role: string, status = "active") =>
    one(
      sql`insert into users (name, email, role, status) values (${name}, ${`${name.toLowerCase().replace(/\W/g, "")}@test.example`}, ${role}, ${status}) returning id`,
    );
  const owner = await user("Dono Teste", "owner");
  const formerManager = await user("Ex Gerente", "manager", "inactive");
  const installer = await user("Mestre Teste", "installer");
  const city = await one(
    sql`insert into cities (code, slug, name) values ('TST', 'test-city', 'Cidade Teste') returning id`,
  );
  const client = await one(
    sql`insert into clients (name, phone_e164, city_id) values ('Cliente Exemplo', '+5547900000001', ${city}) returning id`,
  );
  const order = async () => {
    const { rows } = await tx.execute<{ id: string; number: number }>(
      sql`insert into orders (client_id, city_id, title) values (${client}, ${city}, 'Teste') returning id, number`,
    );
    return rows[0] as { id: string; number: number };
  };
  const quoted = await order();
  const empty = await order();
  const service = (code: string, name: string, base: number) =>
    one(
      sql`insert into services (code, name_ru, name_pt, base_price_cents, b2b_price_cents) values (${code}, ${code}, ${name}, ${base}, ${base}) returning id`,
    );
  const tv = await service("tv-test", "Instalação de TV", 38_000);
  const blind = await service("blind-test", "Instalação de persiana", 15_000);
  const start = new Date(AT.getTime() - 20 * DAY);
  await tx.execute(
    sql`insert into price_steps (code, name, multiplier_bp, active_from) values ('base', 'base', 10000, ${start}), ('plus20', 'plus20', 12000, ${start}), ('b2b', 'b2b', 10000, ${start})`,
  );
  await tx.execute(
    sql`insert into settings (key, value, effective_from) values (${QUOTE_RULES_KEY}, ${JSON.stringify(rules)}, ${start}), (${TRAVEL_KEY}, ${JSON.stringify({ "test-city": { feeCents: 5_000, costCents: 3_500 } })}, ${start})`,
  );
  const storage = new MemoryFileStorage();
  const deps: QuotePdfDeps = { db: tx, storage, linkKey: KEY, baseUrl: BASE };
  const input: QuoteInput = {
    orderId: quoted.id,
    priceStep: "plus20",
    items: [
      { serviceId: tv, qty: 1 },
      { serviceId: blind, qty: 2, note: "sala" },
    ],
    modifiers: { highCeiling: true, porcelainPoints: 1, urgent: false },
  };
  const draft = (changes: Partial<QuoteInput> = {}) =>
    saveQuoteDraft(tx, { record: () => undefined }, owner, { ...input, ...changes }, AT);
  return { owner, formerManager, installer, quoted, empty, storage, deps, draft };
}

const exportEntries = (tx: DbExecutor) =>
  tx.execute<{ entity_type: string; action: string; actor_id: string; summary_ru: string; diff: unknown }>(
    sql`select entity_type, action, actor_id, summary_ru, diff from audit_events where action = 'export' and entity_type = 'quote_pdf' and occurred_at >= ${AT} order by seq`,
  );

const tokenOf = (link: string) => link.slice(`${BASE}/q/`.length);

describe("quote PDF (B-16)", () => {
  it("works for the app's database role under row-level security (B-11)", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      await f.draft();
      await tx.execute(sql`set local role casaprumo_app`);
      // Forget the scope saveQuoteDraft left in this transaction: each call must name its own.
      await tx.execute(
        sql`select set_config('casaprumo.scope_role', '', true), set_config('casaprumo.scope_user', '', true)`,
      );
      const pdf = await issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, AT);
      expect(pdf.reused).toBe(false);
      await tx.execute(
        sql`select set_config('casaprumo.scope_role', '', true), set_config('casaprumo.scope_user', '', true)`,
      );
      expect(await openClientQuotePdf(f.deps, tokenOf(pdf.clientLink), AT)).not.toBeNull();
      // An installer may not make one, and the refusal comes before any row is read.
      expect(
        await codeOf(issueQuotePdf(f.deps, context(f.installer), f.installer, f.quoted.number, AT)),
      ).toBe("FORBIDDEN");
    }));

  it("makes the PDF from the stored quote, references the file and journals the export", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const saved = await f.draft();
      const before = (await exportEntries(tx)).rows.length;

      const pdf = await issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, AT);

      expect(pdf.reused).toBe(false);
      expect(pdf.quoteId).toBe(saved.quoteId);
      expect(pdf.totalCents).toBe(saved.totalCents);
      // 12:00 on Dec 15 in São Paulo + 7 days → valid through Dec 22, 23:59:59.999 local.
      expect(pdf.validUntil.toISOString()).toBe("2026-12-23T02:59:59.999Z");
      expect(pdf.clientLink.startsWith(`${BASE}/q/${pdf.fileId}.`)).toBe(true);
      expect(Buffer.from(pdf.bytes.subarray(0, 5)).toString()).toBe("%PDF-");

      const text = pdfTextLines(pdf.bytes).join("\n");
      expect(text).toContain("Cliente Exemplo");
      expect(text).toContain("Instalação de TV");
      expect(text).toContain("R$ 1.190,80"); // the engine's total, never recomputed

      const { rows: file } = await tx.execute(
        sql`select f.mime, f.size_bytes::int as size, f.entity_type, f.entity_id, f.uploaded_by, f.s3_key,
                   q.pdf_file_id, q.valid_until
              from files f join quotes q on q.pdf_file_id = f.id where f.id = ${pdf.fileId}`,
      );
      expect(file[0]).toMatchObject({
        mime: "application/pdf",
        size: pdf.bytes.byteLength,
        entity_type: "quote",
        entity_id: saved.quoteId,
        uploaded_by: f.owner,
        pdf_file_id: pdf.fileId,
      });
      expect(file[0].valid_until).toBeNull(); // a draft's validity is the PDF's, not the quote's
      expect(await f.storage.get(file[0].s3_key as string)).toEqual(pdf.bytes);

      const entries = (await exportEntries(tx)).rows;
      expect(entries).toHaveLength(before + 1);
      expect(entries.at(-1)).toMatchObject({ action: "export", actor_id: f.owner });
      expect(entries.at(-1)!.summary_ru).toContain(`#${String(f.quoted.number).padStart(4, "0")}`);
      expect(entries.at(-1)!.diff).toMatchObject({
        after: { format: "pdf", fileId: pdf.fileId, totalCents: saved.totalCents, reused: false },
      });
    }));

  it("reuses the current PDF, journals every take, and makes a new one after the draft changes", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      await f.draft();
      const first = await issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, AT);
      const again = await issueQuotePdf(
        f.deps,
        context(f.owner),
        f.owner,
        f.quoted.number,
        new Date(AT.getTime() + DAY),
      );
      expect(again).toMatchObject({ reused: true, fileId: first.fileId });
      expect(again.validUntil.getTime()).toBe(first.validUntil.getTime());
      const entries = (await exportEntries(tx)).rows;
      expect(entries.at(-1)!.diff).toMatchObject({ after: { reused: true } });

      await f.draft({
        quoteId: first.quoteId,
        modifiers: { highCeiling: false, porcelainPoints: 0, urgent: false },
      });
      const { rows } = await tx.execute(
        sql`select pdf_file_id, valid_until from quotes where id = ${first.quoteId}`,
      );
      expect(rows[0]).toEqual({ pdf_file_id: null, valid_until: null });

      const changed = await issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, AT);
      expect(changed.reused).toBe(false);
      expect(changed.fileId).not.toBe(first.fileId);
      expect(changed.totalCents).toBe(86_600); // 456 + 2 × 180 + travel 50
      // The old link showed the old prices: it no longer opens.
      expect(await openClientQuotePdf(f.deps, tokenOf(first.clientLink), AT)).toBeNull();
      expect(await openClientQuotePdf(f.deps, tokenOf(changed.clientLink), AT)).not.toBeNull();
    }));

  it("makes a new PDF with new dates once a draft's PDF has expired", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      await f.draft();
      const first = await issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, AT);
      const later = new Date(first.validUntil.getTime() + 1);
      const renewed = await issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, later);
      expect(renewed.reused).toBe(false);
      expect(renewed.validUntil.toISOString()).toBe("2026-12-31T02:59:59.999Z"); // made on Dec 23, valid through Dec 30;
    }));

  it("opens the client link only while it is signed, current and unexpired", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      await f.draft();
      const pdf = await issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, AT);
      const token = tokenOf(pdf.clientLink);

      const opened = await openClientQuotePdf(f.deps, token, AT);
      expect(opened?.bytes).toEqual(pdf.bytes);
      expect(opened?.fileName).toBe(`Orcamento-Casa-Prumo-${String(f.quoted.number).padStart(4, "0")}.pdf`);

      const tampered = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
      expect(await openClientQuotePdf(f.deps, tampered, AT)).toBeNull();
      expect(
        await openClientQuotePdf(
          { ...f.deps, linkKey: quoteLinkKey("another-secret-that-is-also-long-enough-0123") },
          token,
          AT,
        ),
      ).toBeNull();
      expect(await openClientQuotePdf(f.deps, token, new Date(pdf.validUntil.getTime() + 1))).toBeNull();

      await tx.execute(sql`update files set deleted_at = now() where id = ${pdf.fileId}`);
      expect(await openClientQuotePdf(f.deps, token, AT)).toBeNull();
    }));

  it("keeps a sent quote's PDF and refuses to make a different one when its file is gone", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      await f.draft();
      const pdf = await issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, AT);
      await tx.execute(
        sql`update quotes set sent_at = ${AT}, valid_until = ${pdf.validUntil} where id = ${pdf.quoteId}`,
      );

      const afterExpiry = new Date(pdf.validUntil.getTime() + DAY);
      const kept = await issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, afterExpiry);
      expect(kept).toMatchObject({ reused: true, fileId: pdf.fileId });

      const { rows } = await tx.execute<{ s3_key: string }>(
        sql`select s3_key from files where id = ${pdf.fileId}`,
      );
      f.storage.files.delete(rows[0].s3_key);
      expect(await codeOf(issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, AT))).toBe(
        "PDF_FILE_MISSING",
      );
    }));

  it("makes no PDF of a draft whose prices are no longer today's (B-17a)", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      await f.draft();
      const before = (await exportEntries(tx)).rows.length;
      await tx.execute(sql`update services set base_price_cents = base_price_cents + 1000`);
      expect(await codeOf(issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, AT))).toBe(
        "QUOTE_OUTDATED",
      );
      expect((await exportEntries(tx)).rows).toHaveLength(before);
      expect(f.storage.files.size).toBe(0);
    }));

  it("refuses people who may not quote, orders with no quote and stored totals that do not add up", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const saved = await f.draft();
      const before = (await exportEntries(tx)).rows.length;
      const issue = (actor: string, number = f.quoted.number) =>
        codeOf(issueQuotePdf(f.deps, context(actor), actor, number, AT));

      expect(await issue(f.installer)).toBe("FORBIDDEN");
      expect(await issue(f.formerManager)).toBe("FORBIDDEN");
      expect(await issue(f.owner, f.empty.number)).toBe("QUOTE_NOT_FOUND");

      // The schema keeps total = subtotal + modifiers + travel; a line that no longer adds up is caught here.
      await tx.execute(
        sql`update quote_items set unit_price_cents = unit_price_cents + 1 where quote_id = ${saved.quoteId} and position = 0`,
      );
      expect(await issue(f.owner)).toBe("QUOTE_TOTALS_MISMATCH");

      expect((await exportEntries(tx)).rows).toHaveLength(before);
      const { rows } = await tx.execute(sql`select count(*)::int as n from files`);
      expect(rows[0]).toEqual({ n: 0 });
      expect(f.storage.files.size).toBe(0);
    }));
});
