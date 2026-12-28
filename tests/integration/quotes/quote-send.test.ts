import { TransactionRollbackError, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { rolePermissionRows } from "@/lib/permissions";
import { auditContextFromRequest, type AuditContext, type DbExecutor } from "@/server/audit";
import { MemoryFileStorage } from "@/server/files";
import {
  QuoteError,
  QUOTE_RULES_KEY,
  saveOrderQuoteDraft,
  saveQuoteDraft,
  TRAVEL_KEY,
  type QuoteInput,
} from "@/server/quotes";
import { openClientQuotePdf, quoteLinkKey, type QuotePdfDeps } from "@/server/quotes/pdf";
import { openSentQuoteChat, sendQuote } from "@/server/quotes/send";
import { databaseUrl } from "../db/helpers";

// B-17b on a real PostgreSQL: sending checks today's prices, takes the PDF,
// marks the quote sent with its validity, moves a new lead to "quote sent",
// prepares the wa.me chat in the message log and journals it, all at once.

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

/** What the screen saved and showed: the send must match it. */
const shown = (q: { quoteId: string; totalCents: number }) => ({
  quoteId: q.quoteId,
  totalCents: q.totalCents,
});
const NO_QUOTE = { quoteId: "00000000-0000-7000-8000-000000000000", totalCents: 0 };

const context = (actorId: string): AuditContext =>
  auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
    actorType: "user",
    actorId,
    actorRole: "owner",
  });

const clearScope = (tx: DbExecutor) =>
  tx.execute(
    sql`select set_config('casaprumo.scope_role', '', true), set_config('casaprumo.scope_user', '', true)`,
  );

async function fixture(tx: DbExecutor) {
  const one = async (query: ReturnType<typeof sql>) =>
    ((await tx.execute<{ id: string }>(query)).rows[0] as { id: string }).id;
  const user = (name: string, role: string) =>
    one(
      sql`insert into users (name, email, role, status) values (${name}, ${`${name.toLowerCase().replace(/\W/g, "")}@test.example`}, ${role}, 'active') returning id`,
    );
  const owner = await user("Dono Teste", "owner");
  const manager = await user("Gerente Teste", "manager");
  const installer = await user("Mestre Teste", "installer");
  const city = await one(
    sql`insert into cities (code, slug, name) values ('TST', 'test-city', 'Cidade Teste') returning id`,
  );
  const client = await one(
    sql`insert into clients (name, phone_e164, city_id) values ('Cliente Exemplo Silva', '+5547900000001', ${city}) returning id`,
  );
  const order = async () => {
    const { rows } = await tx.execute<{ id: string; number: number }>(
      sql`insert into orders (client_id, city_id, title) values (${client}, ${city}, 'Teste') returning id, number`,
    );
    return rows[0] as { id: string; number: number };
  };
  const quoted = await order();
  const empty = await order();
  const service = (code: string, name: string, phrase: string, base: number) =>
    one(
      sql`insert into services (code, name_ru, name_pt, pt_phrase, base_price_cents, b2b_price_cents) values (${code}, ${code}, ${name}, ${phrase}, ${base}, ${base}) returning id`,
    );
  const tv = await service("tv-test", "Instalação de TV", "a TV", 38_000);
  const blind = await service("blind-test", "Instalação de persiana", "as persianas", 15_000);
  const start = new Date(AT.getTime() - 20 * DAY);
  await tx.execute(
    sql`insert into price_steps (code, name, multiplier_bp, active_from) values ('base', 'base', 10000, ${start}), ('plus20', 'plus20', 12000, ${start}), ('b2b', 'b2b', 10000, ${start})`,
  );
  await tx.execute(
    sql`insert into settings (key, value, effective_from) values (${QUOTE_RULES_KEY}, ${JSON.stringify(rules)}, ${start}), (${TRAVEL_KEY}, ${JSON.stringify({ "test-city": { feeCents: 5_000, costCents: 3_500 } })}, ${start})`,
  );
  // The default role matrix (B-10): the manager may edit Orders.
  await tx.insert(schema.rolePermissions).values(rolePermissionRows());
  const storage = new MemoryFileStorage();
  const deps: QuotePdfDeps = { db: tx, storage, linkKey: KEY, baseUrl: BASE };
  const input: QuoteInput = {
    orderId: quoted.id,
    priceStep: "plus20",
    items: [
      { serviceId: tv, qty: 1 },
      { serviceId: blind, qty: 2, note: "sala" },
    ],
    modifiers: { highCeiling: false, porcelainPoints: 0, urgent: false },
  };
  const draft = (changes: Partial<QuoteInput> = {}) =>
    saveQuoteDraft(tx, { record: () => undefined }, owner, { ...input, ...changes }, AT);
  return { owner, manager, installer, quoted, empty, storage, deps, draft, input, tv, blind };
}

const count = async (tx: DbExecutor, table: "message_queue" | "files") =>
  (
    (await tx.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${table}`))).rows[0] as {
      n: number;
    }
  ).n;

const journal = (tx: DbExecutor) =>
  tx.execute<{ action: string; entity_type: string; diff: Record<string, Record<string, unknown>> }>(
    sql`select action, entity_type, diff from audit_events where occurred_at >= ${AT} and entity_type in ('quote', 'quote_pdf') order by seq`,
  );

describe("sending a quote to WhatsApp (B-17b)", () => {
  it("marks the quote sent with its PDF's validity, prepares the chat and journals it; sending again writes nothing", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const saved = await f.draft();
      const total = formatMoney(saved.totalCents);
      const before = (await journal(tx)).rows.length;

      const sent = await sendQuote(f.deps, context(f.manager), f.manager, f.quoted.number, shown(saved), AT);
      expect(sent.alreadySent).toBe(false);
      expect(sent.totalCents).toBe(saved.totalCents);
      expect(sent.text).toContain(
        "Olá, Cliente! Segue o orçamento da Casa Prumo para instalar a TV e as persianas: ",
      );
      expect(sent.text).toContain(total);
      const link = sent.text.split("\n").at(-1)!;
      expect(link.startsWith(`${BASE}/q/`)).toBe(true);
      expect(sent.waLink).toBe(`https://wa.me/5547900000001?text=${encodeURIComponent(sent.text)}`);
      // "Válido até" is the end of the São Paulo day 7 days after today.
      expect(sent.validUntil.toISOString()).toBe("2026-12-23T02:59:59.999Z");
      expect(await openClientQuotePdf(f.deps, link.slice(`${BASE}/q/`.length), AT)).not.toBeNull();

      const { rows: quoteRows } = await tx.execute(
        sql`select sent_at = ${AT} as sent_now, valid_until = ${sent.validUntil} as valid_until_pdf, pdf_file_id is not null as has_pdf from quotes where id = ${sent.quoteId}`,
      );
      expect(quoteRows[0]).toEqual({ sent_now: true, valid_until_pdf: true, has_pdf: true });
      const { rows: orderRows } = await tx.execute(sql`select status from orders where id = ${f.quoted.id}`);
      expect(orderRows[0]).toEqual({ status: "quote_sent" });
      const { rows: chats } = await tx.execute(
        sql`select kind, status, rendered_text, wa_link, created_by, order_id, quote_id from message_queue`,
      );
      expect(chats).toEqual([
        {
          kind: "service",
          status: "prepared",
          rendered_text: sent.text,
          wa_link: sent.waLink,
          created_by: f.manager,
          order_id: f.quoted.id,
          quote_id: sent.quoteId,
        },
      ]);
      // B-18: the +24 h and +72 h reminders, inside the working hours (Tuesday 12:00 → Wednesday and Friday 12:00).
      const { rows: reminders } = await tx.execute<{ kind: string; due_at: Date; status: string }>(
        sql`select kind, due_at, status from follow_ups where quote_id = ${sent.quoteId} order by due_at`,
      );
      expect(reminders.map((r) => [r.kind, new Date(r.due_at).toISOString(), r.status])).toEqual([
        ["retorno_24h", "2026-12-16T15:00:00.000Z", "pending"],
        ["ultimo_72h", "2026-12-18T15:00:00.000Z", "pending"],
      ]);
      const entries = (await journal(tx)).rows.slice(before);
      expect(entries.map((e) => `${e.action}/${e.entity_type}`)).toEqual([
        "export/quote_pdf",
        "send_prepared/quote",
      ]);
      expect(entries[1].diff.after).toMatchObject({
        totalCents: saved.totalCents,
        messageId: sent.messageId,
        orderStatus: "quote_sent",
        messageEdited: false,
      });
      // The text and the phone stay out of the journal.
      expect(JSON.stringify(entries[1].diff)).not.toContain("5547900000001");
      expect(JSON.stringify(entries[1].diff)).not.toContain("Cliente");

      const again = await sendQuote(
        f.deps,
        context(f.owner),
        f.owner,
        f.quoted.number,
        shown(saved),
        new Date(AT.getTime() + DAY),
      );
      expect(again).toMatchObject({
        alreadySent: true,
        messageId: sent.messageId,
        waLink: sent.waLink,
        sentAt: AT,
        validUntil: sent.validUntil,
      });
      expect(await count(tx, "message_queue")).toBe(1);
      expect((await journal(tx)).rows.length).toBe(before + 2);
      // B-34: the order's funnel step, once, at the send and valued at the quote.
      const { rows: steps } = await tx.execute<{ ts: Date; value_cents: string; source: string }>(
        sql`select ts, value_cents, source from metric_events where order_id = ${f.quoted.id} and stage = 'quote_sent'`,
      );
      expect(steps.map((e) => [new Date(e.ts).toISOString(), Number(e.value_cents), e.source])).toEqual([
        [AT.toISOString(), saved.totalCents, "app"],
      ]);
    }));

  it("a quote sent before opens on the client's phone of that moment, by a repeat send and by its chat link (C-29)", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const saved = await f.draft();
      const open = (actor: string, order: number, quoteId: string) =>
        openSentQuoteChat(tx, context(actor), actor, order, quoteId);
      // A draft has no chat yet.
      expect(await codeOf(open(f.owner, f.quoted.number, saved.quoteId))).toBe("QUOTE_CHANGED");
      const sent = await sendQuote(f.deps, context(f.manager), f.manager, f.quoted.number, shown(saved), AT);
      const linkTo = (digits: string) => `https://wa.me/${digits}?text=${encodeURIComponent(sent.text)}`;
      expect(sent.waLink).toBe(linkTo("5547900000001"));

      await tx.execute(
        sql`update clients set phone_e164 = '+5547900007777' where phone_e164 = '+5547900000001'`,
      );
      const again = await sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(saved), AT);
      expect(again).toMatchObject({ alreadySent: true, text: sent.text, waLink: linkTo("5547900007777") });

      const before = (await journal(tx)).rows.length;
      // As the app's database role under row-level security, too.
      await tx.execute(sql`set local role casaprumo_app`);
      await clearScope(tx);
      expect(await open(f.manager, f.quoted.number, sent.quoteId)).toEqual({
        waLink: linkTo("5547900007777"),
      });
      expect(await codeOf(open(f.installer, f.quoted.number, sent.quoteId))).toBe("FORBIDDEN");
      // Another order's number, or an unknown quote, opens nothing.
      expect(await codeOf(open(f.manager, f.empty.number, sent.quoteId))).toBe("QUOTE_CHANGED");
      expect(await codeOf(open(f.manager, f.quoted.number, NO_QUOTE.quoteId))).toBe("QUOTE_CHANGED");
      await tx.execute(sql`reset role`);

      // The message log keeps the link of the first send; the journal has the second opening, without the phone.
      const { rows: chats } = await tx.execute(sql`select wa_link from message_queue`);
      expect(chats).toEqual([{ wa_link: sent.waLink }]);
      const entries = (await journal(tx)).rows.slice(before);
      expect(entries).toEqual([
        {
          action: "send_prepared",
          entity_type: "quote",
          diff: { after: { messageId: sent.messageId, repeated: true } },
        },
      ]);

      // An erased client (LGPD) gets no chat.
      await tx.execute(sql`update clients set deleted_at = now()`);
      expect(await codeOf(open(f.owner, f.quoted.number, sent.quoteId))).toBe("ORDER_NOT_FOUND");
    }));

  it("sends the owner's edited message only when it names the saved total", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const saved = await f.draft({ clientMessage: "Oi! O valor fica R$ 1,00. Pode ser?" });
      expect(
        await codeOf(sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(saved), AT)),
      ).toBe("QUOTE_MESSAGE_TOTAL");
      const { rows } = await tx.execute(sql`select sent_at from quotes`);
      expect(rows[0]).toEqual({ sent_at: null });
      expect(await count(tx, "message_queue")).toBe(0);
      expect(await count(tx, "files")).toBe(0);

      const text = `Oi! O valor fica ${formatMoney(saved.totalCents).replace(/\s/g, " ")}. Pode ser?`;
      const edited = await f.draft({ clientMessage: text, quoteId: saved.quoteId });
      const sent = await sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(edited), AT);
      expect(sent.text.startsWith(`${text}\n\n${BASE}/q/`)).toBe(true);
    }));

  it("refuses an outdated draft, an order without a quote and a person who may not quote, writing nothing", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const saved = await f.draft();
      const send = (actor: string, order: number, expected: { quoteId: string; totalCents: number }) =>
        codeOf(sendQuote(f.deps, context(actor), actor, order, expected, AT));
      // Another total or another quote than the screen showed (a save in another tab meanwhile).
      expect(
        await send(f.owner, f.quoted.number, { ...shown(saved), totalCents: saved.totalCents + 100 }),
      ).toBe("QUOTE_CHANGED");
      expect(await send(f.owner, f.quoted.number, NO_QUOTE)).toBe("QUOTE_CHANGED");
      await tx.execute(sql`update services set base_price_cents = 40000 where code = 'tv-test'`);
      expect(await send(f.owner, f.quoted.number, shown(saved))).toBe("QUOTE_OUTDATED");
      expect(await send(f.owner, f.empty.number, NO_QUOTE)).toBe("QUOTE_NOT_FOUND");
      expect(await send(f.owner, 999_999, NO_QUOTE)).toBe("ORDER_NOT_FOUND");
      expect(await send(f.installer, f.quoted.number, shown(saved))).toBe("FORBIDDEN");
      const { rows } = await tx.execute(sql`select count(*)::int as n from quotes where sent_at is not null`);
      expect(rows[0]).toEqual({ n: 0 });
      expect(await count(tx, "message_queue")).toBe(0);
      expect(await count(tx, "files")).toBe(0);
    }));

  it("works for the app's database role under row-level security (B-11)", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const saved = await f.draft();
      await tx.execute(sql`set local role casaprumo_app`);
      await clearScope(tx);
      const sent = await sendQuote(f.deps, context(f.manager), f.manager, f.quoted.number, shown(saved), AT);
      expect(sent.alreadySent).toBe(false);
      await clearScope(tx);
      const again = await sendQuote(f.deps, context(f.manager), f.manager, f.quoted.number, shown(saved), AT);
      expect(again.messageId).toBe(sent.messageId);
    }));

  it("from the screen: save, send, save the same again and send again repeat one send", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const audit = { record: () => undefined };
      const input = {
        orderNumber: f.quoted.number,
        priceStep: "plus20" as const,
        items: [
          { serviceId: f.tv, qty: 1 },
          { serviceId: f.blind, qty: 2, note: "sala" },
        ],
        modifiers: { highCeiling: false, porcelainPoints: 0, urgent: false },
        followUp: true,
      };
      const first = await saveOrderQuoteDraft(tx, audit, f.owner, input, AT);
      const sent = await sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(first), AT);
      const later = new Date(AT.getTime() + DAY);
      // The same draft again: nothing new, the sent quote comes back.
      const same = await saveOrderQuoteDraft(tx, audit, f.owner, input, later);
      expect(same).toMatchObject({ quoteId: sent.quoteId, changed: false, created: false });
      const again = await sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(same), later);
      expect(again).toMatchObject({ alreadySent: true, messageId: sent.messageId });
      expect(await count(tx, "message_queue")).toBe(1);
      const { rows } = await tx.execute(sql`select count(*)::int as n from quotes`);
      expect(rows[0]).toEqual({ n: 1 });
      const { rows: sends } = await tx.execute(
        sql`select count(*)::int as n from audit_events where action = 'send_prepared' and entity_id = ${sent.quoteId}`,
      );
      expect(sends[0]).toEqual({ n: 1 });

      // A change starts a new draft, which is sent on its own.
      const changed = await saveOrderQuoteDraft(tx, audit, f.owner, { ...input, followUp: false }, later);
      expect(changed).toMatchObject({ changed: true, created: true });
      expect(changed.quoteId).not.toBe(sent.quoteId);
    }));

  it("an expired sent quote is not sent again; saving it starts a new draft", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const audit = { record: () => undefined };
      const input = {
        orderNumber: f.quoted.number,
        priceStep: "plus20" as const,
        items: [{ serviceId: f.tv, qty: 1 }],
        modifiers: { highCeiling: false, porcelainPoints: 0, urgent: false },
      };
      const first = await saveOrderQuoteDraft(tx, audit, f.owner, input, AT);
      const sent = await sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(first), AT);
      const expired = new Date(sent.validUntil.getTime() + 1);
      expect(
        await codeOf(sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(first), expired)),
      ).toBe("QUOTE_EXPIRED");
      const fresh = await saveOrderQuoteDraft(tx, audit, f.owner, input, expired);
      expect(fresh).toMatchObject({ changed: true, created: true });
    }));

  it("does not hand out the emptied chat of an erased client (C-27)", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const saved = await f.draft();
      const send = () => sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(saved), AT);
      await send();
      await tx.execute(
        sql`update clients set deleted_at = ${AT} where id = (select client_id from orders where id = ${f.quoted.id})`,
      );
      const { rows } = await tx.execute(sql`select rendered_text, wa_link from message_queue`);
      expect(rows).toEqual([{ rendered_text: "—", wa_link: "https://wa.me/" }]);
      expect(await codeOf(send())).toBe("QUOTE_ALREADY_SENT");
    }));

  it("tells a washing client what is washed, with the area priced per m² (B-50)", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const { rows } = await tx.execute<{ id: string }>(
        sql`insert into services (code, name_ru, name_pt, pt_phrase, unit, work, base_price_cents, b2b_price_cents) values ('facade-test', 'facade-test', 'Lavagem de fachada', 'a fachada da casa', 'square_meter', 'washing', 1200, 1200) returning id`,
      );
      const facade = (rows[0] as { id: string }).id;
      const saved = await f.draft({
        items: [
          { serviceId: facade, qty: 120 },
          { serviceId: f.tv, qty: 1 },
        ],
      });
      // +20 %: 120 m² × R$ 14,40 + R$ 456,00, travel R$ 50,00.
      expect(saved.totalCents).toBe(172_800 + 45_600 + 5_000);
      const sent = await sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(saved), AT);
      expect(sent.text).toContain(
        "Casa Prumo para instalar a TV e lavar a fachada da casa com alta pressão: R$ 2.234,00.",
      );
    }));

  it("leaves an order past «new lead» where it is and gives the client a PDF of today", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      await tx.execute(sql`update orders set status = 'quote_sent' where id = ${f.quoted.id}`);
      const saved = await f.draft();
      // A draft PDF of 5 days ago would leave the client 2 days: sending makes it again.
      const early = new Date(AT.getTime() - 5 * DAY);
      await saveQuoteDraft(
        tx,
        { record: () => undefined },
        f.owner,
        { ...f.input, quoteId: saved.quoteId },
        early,
      );
      const { issueQuotePdf } = await import("@/server/quotes/pdf");
      const old = await issueQuotePdf(f.deps, context(f.owner), f.owner, f.quoted.number, early);
      const sent = await sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(saved), AT);
      expect(sent.validUntil.toISOString()).toBe("2026-12-23T02:59:59.999Z");
      expect(sent.validUntil.getTime()).toBeGreaterThan(old.validUntil.getTime());
      expect(await count(tx, "files")).toBe(2);
      const { rows } = await tx.execute(sql`select status from orders where id = ${f.quoted.id}`);
      expect(rows[0]).toEqual({ status: "quote_sent" });
      const { rows: entries } = await tx.execute<{ diff: Record<string, Record<string, unknown>> }>(
        sql`select diff from audit_events where action = 'send_prepared' and entity_id = ${sent.quoteId}`,
      );
      expect(entries[0].diff.before.orderStatus).toBe("quote_sent");
      expect(entries[0].diff.after.orderStatus).toBe("quote_sent");
    }));

  it("an installer under row-level security cannot read or write the message log", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const saved = await f.draft();
      const sent = await sendQuote(f.deps, context(f.owner), f.owner, f.quoted.number, shown(saved), AT);
      const { rows } = await tx.execute<{ client_id: string }>(
        sql`select client_id from message_queue where id = ${sent.messageId}`,
      );
      await tx.execute(sql`set local role casaprumo_app`);
      await tx.execute(
        sql`select set_config('casaprumo.scope_role', 'installer', true), set_config('casaprumo.scope_user', ${f.installer}, true)`,
      );
      expect(await count(tx, "message_queue")).toBe(0);
      await expect(
        tx.execute(
          sql`insert into message_queue (client_id, kind, rendered_text, wa_link) values (${rows[0].client_id}, 'service', 'x', 'https://wa.me/1')`,
        ),
      ).rejects.toThrow();
    }));
});
