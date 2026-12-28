import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { Role } from "@/demo/types";
import { rowScopeOf, setRowScope, systemScope, type RowScope } from "@/server/access/rows";
import { systemContext, withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import { openCase } from "@/server/cases/service";
import {
  ClientErasureError,
  eraseClient,
  previewClientErasure,
  type ClientErasureRequest,
} from "@/server/clients/erase";
import { eraseClientFiles } from "@/server/clients/erase-files";
import { MemoryFileStorage } from "@/server/files";
import { clientFilesEraseJob } from "@/server/jobs/client-files";
import { moveOrder } from "@/server/orders/moves";
import { bookPix } from "@/server/payments/booking";
import { asOwner, inWorld } from "../installer/world";
import { PLANTED, plantSql } from "./plant";

// C-30 on a real PostgreSQL, as the app role with row-level security: a client
// with something personal in every place docs/LGPD.md lists is erased by the
// owner alone; nothing of the person is left in any table, the money is the
// same to the cent, and the files leave the storage, at once or later.

type Rows = Record<string, unknown>;
const rows = async <T extends Rows>(tx: DbExecutor, query: ReturnType<typeof sql>) =>
  asOwner(tx, async () => (await tx.execute<T>(query)).rows);

async function personOf(tx: DbExecutor, role: Role): Promise<string> {
  const [found] = await rows<{ id: string }>(
    tx,
    sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
  );
  if (found) return found.id;
  const [made] = await rows<{ id: string }>(
    tx,
    sql`insert into users (name, email, role, status) values ('Pessoa Teste', ${`${role}@test.example`}, ${role}, 'active') returning id`,
  );
  return made!.id;
}

const contextOf = (actorId: string, actorRole: Role): AuditContext => ({
  actorType: "user",
  actorId,
  actorRole,
  channel: "web",
});

const erase = (
  tx: DbExecutor,
  actorId: string,
  request: Partial<ClientErasureRequest> & { clientId: string },
  role: Role = "owner",
) =>
  withAudit(tx, contextOf(actorId, role), (inner, audit) =>
    eraseClient(inner, audit, actorId, { typedName: PLANTED.name, moneySettled: false, ...request }),
  );

const code = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "erased";
  } catch (error) {
    if (error instanceof ClientErasureError) return error.code;
    throw error;
  }
};

/** Plants the marker words and returns the client's id. */
async function planted(tx: DbExecutor): Promise<string> {
  await asOwner(tx, async () => {
    for (const statement of plantSql) await tx.execute(sql.raw(statement));
  });
  const [client] = await rows<{ id: string }>(tx, sql`select id from clients where name = ${PLANTED.name}`);
  return client!.id;
}

/** Tables that still hold a planted word anywhere in a row, the journal included. */
async function leaks(tx: DbExecutor): Promise<string[]> {
  return asOwner(tx, async () => {
    const { rows: tables } = await tx.execute<{ name: string }>(
      sql`select tablename as name from pg_tables where schemaname = 'public' order by tablename`,
    );
    const pattern = PLANTED.leaks.join("|");
    const found: string[] = [];
    for (const { name } of tables) {
      const { rows: hit } = await tx.execute(
        sql`select 1 from ${sql.identifier(name)} as r where r::text ~* ${pattern} limit 1`,
      );
      if (hit.length > 0) found.push(name);
    }
    return found;
  });
}

/** Every sum the books, the payouts and the reports are made of. */
const money = (tx: DbExecutor) =>
  rows(
    tx,
    sql`select (select json_agg(x order by x.id) from (select id, type, category, amount_cents, date, order_id from ledger_entries) x) as ledger,
               (select json_agg(x order by x.id) from (select id, order_id, amount_cents, status, txid, e2e_id, paid_at from payments) x) as payments,
               (select json_agg(x order by x.id) from (select id, number, status, final_amount_cents, paid_at from orders) x) as orders,
               (select json_agg(x order by x.id) from (select id, total_cents, sent_at from quotes) x) as quotes,
               (select json_agg(x order by x.id) from (select id, amount_cents, order_action, reversed_at from payment_refunds) x) as refunds,
               (select json_agg(x order by x.id) from (select id, amount_cents, status from partner_commissions) x) as commissions,
               (select json_agg(x order by x.id) from (select id, amount_cents, status from overpayments) x) as overpayments,
               (select json_agg(x order by x.id) from (select id, amount_cents from payout_adjustments) x) as adjustments`,
  );

const foldersOf = async (tx: DbExecutor, clientId: string) =>
  (
    await rows<{ file_prefixes: string[] }>(
      tx,
      sql`select file_prefixes from client_erasures where client_id = ${clientId}`,
    )
  )[0]!.file_prefixes;

/** Emptied, replaced by «—» or deleted with the row. */
const ERASED = [
  "bot_conversations.city",
  "bot_conversations.district",
  "bot_conversations.first_name",
  "bot_conversations.ig_username",
  "bot_conversations.manychat_contact_id",
  "bot_conversations.photo_url",
  "cases.description",
  "cases.resolution",
  "clients.address",
  "clients.condo",
  "clients.district",
  "clients.name",
  "clients.notes",
  "clients.phone_e164",
  "clients.tags",
  "jobs.start_geo",
  "leads.utm",
  "measurement_sets.place",
  "measurements.field",
  "measurements.label_pt",
  "measurements.label_ru",
  "measurements.note",
  "message_queue.rendered_text",
  "message_queue.wa_link",
  "orders.title",
  "payments.payer_name_masked",
  "quote_items.note",
  "quote_items.pt_phrase",
  "quotes.client_message",
  "reviews.author_masked",
  "reviews.external_id",
  "stock_movements.note",
];

/** Texts of the books: they stay, without the client's name and phone. */
const CLEANED = [
  "ledger_entries.description",
  "orders.paid_override_reason",
  "overpayments.reason",
  "partner_commissions.reason",
  "payment_refunds.reason",
  "payment_refunds.reversal_reason",
  "payments.reversal_reason",
  "payout_adjustments.reason",
  "unmatched_payments.resolution_note",
];

/** Nothing about the person: codes, sums, steps, bank ids of the payment. */
const KEPT = [
  "bot_conversations.last_step",
  "bot_conversations.service",
  "bot_step_events.step",
  "client_erasures.file_prefixes",
  "clients.campaign_code",
  "clients.source_detail",
  "jobs.checklist",
  "leads.campaign_code",
  "message_queue.campaign",
  "metric_events.campaign_code",
  "metric_events.idempotency_key",
  "order_margins.breakdown",
  "order_margins.reason",
  "order_margins.revenue_source",
  "orders.margin_snapshot",
  "payment_refund_clashes.bank_refund_id",
  "payment_refund_clashes.e2e_id",
  "payment_refunds.bank_refund_id",
  "payments.e2e_id",
  "payments.raw_ref",
  "payments.txid",
  "pix_charges.qr_payload",
  "pix_charges.txid",
  "quote_items.modifiers",
  "quotes.modifiers",
];

describe("erasing a client at their request (C-30, LGPD)", () => {
  it("leaves nothing about the person in any table, the money to the cent and a journal entry without the name", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const clientId = await planted(tx);
      // The planted words are found first, so an empty answer below means something.
      expect((await leaks(tx)).length).toBeGreaterThanOrEqual(18);
      const before = await money(tx);

      const preview = await previewClientErasure(tx, owner, clientId);
      expect(preview).toMatchObject({
        name: PLANTED.name,
        openOrders: [],
        openCases: [],
        moneyOrders: [],
        counts: { photos: 1, measurements: 1 },
      });
      expect(preview.orders).toContain("#0125");

      await erase(tx, owner, { clientId });

      expect(await leaks(tx)).toEqual([]);
      expect(await money(tx)).toEqual(before);
      const [client] = await rows(tx, sql`select * from clients where id = ${clientId}`);
      expect(client).toMatchObject({ name: "—", phone_e164: null, marketing_consent: false, tags: [] });
      const [entry] = await rows<{ action: string; summary_ru: string; actor_id: string }>(
        tx,
        sql`select action, summary_ru, actor_id from audit_events where entity_type = 'client' and entity_id = ${clientId} order by seq desc limit 1`,
      );
      expect(entry).toMatchObject({ action: "delete", actor_id: owner });
      expect(entry!.summary_ru).toContain("#0125");
      const [kept] = await rows(
        tx,
        sql`select (select description from ledger_entries where description like 'Бензин к%') as ledger,
                   (select reversal_reason from payment_refunds where reversed_at is not null) as refund,
                   (select l.description from ledger_entries l join payments p on p.id = l.payment_id
                     where p.txid like 'PLANTED%') as stray,
                   (select rating from reviews where client_id = ${clientId}) as rating`,
      );
      // The words of the books stay, the person does not; a reason that was only the name is replaced.
      expect(kept).toEqual({
        ledger: "Бензин к —, —, 20 км",
        refund: "Удалено (LGPD)",
        stray: "Pix без заказа",
        rating: 5,
      });
      expect(await code(erase(tx, owner, { clientId }))).toBe("NOT_FOUND");
    });
  });

  it("is the active owner's alone, in the service and in the database", async () => {
    await inWorld(async (tx, w) => {
      const clientId = await planted(tx);
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const accountant = await personOf(tx, "accountant");
      const contractor = await personOf(tx, "contractor");
      for (const [role, id] of [
        ["manager", manager],
        ["accountant", accountant],
        ["installer", w.installerA],
        ["contractor", contractor],
      ] as const) {
        expect(await code(erase(tx, id, { clientId }, role)), role).toBe("FORBIDDEN");
        expect(await code(previewClientErasure(tx, id, clientId)), role).toBe("FORBIDDEN");
      }
      expect(await code(erase(tx, randomUUID(), { clientId }))).toBe("FORBIDDEN");

      /** Rows changed, or the database's error. */
      const direct = async (scope: RowScope, statement: ReturnType<typeof sql>): Promise<number | string> => {
        try {
          return await tx.transaction(async (inner) => {
            await setRowScope(inner, scope);
            return (await inner.execute(statement)).rowCount ?? 0;
          });
        } catch (error) {
          return (error as { cause?: { message?: string } }).cause?.message ?? "error";
        }
      };
      const mark = sql`update clients set deleted_at = now() where id = ${clientId}`;
      const ownerOnly = "a client is erased by the owner only";
      expect(await direct(rowScopeOf({ role: "manager", personId: manager }), mark)).toBe(ownerOnly);
      expect(await direct(systemScope, mark)).toBe(ownerOnly);
      // Someone who says they are the owner: the database reads the person's role itself.
      expect(await direct(rowScopeOf({ role: "owner", personId: manager }), mark)).toBe(ownerOnly);
      expect(await direct(rowScopeOf({ role: "accountant", personId: accountant }), mark)).not.toBe(1);
      expect(await direct(rowScopeOf({ role: "installer", personId: w.installerA }), mark)).not.toBe(1);
      expect(await direct(rowScopeOf({ role: "contractor", personId: contractor }), mark)).not.toBe(1);
      // An owner whose account was switched off. Only the console makes an owner (migration 0034).
      await setRowScope(tx, systemScope);
      const [former] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status) values ('Dono Antigo', 'dono.antigo@test.example', 'owner', 'inactive') returning id`,
      );
      expect(await code(erase(tx, former!.id, { clientId }))).toBe("FORBIDDEN");
      expect(await code(previewClientErasure(tx, former!.id, clientId))).toBe("FORBIDDEN");
      expect(await direct(rowScopeOf({ role: "owner", personId: former!.id }), mark)).toBe(ownerOnly);
      // Nobody deletes the row itself, or touches the list of erasures.
      const asOwnerScope = rowScopeOf({ role: "owner", personId: owner });
      expect(await direct(asOwnerScope, sql`delete from clients where id = ${clientId}`)).toMatch(
        /permission denied/,
      );
      expect((await leaks(tx)).length).toBeGreaterThan(0);

      await erase(tx, owner, { clientId });
      expect(
        await direct(asOwnerScope, sql`update clients set deleted_at = null where id = ${clientId}`),
      ).toBe("an erased client is not changed");
      expect(await direct(asOwnerScope, sql`delete from client_erasures`)).toMatch(/permission denied/);
      expect(await direct(asOwnerScope, sql`update client_erasures set file_prefixes = '{}'`)).toMatch(
        /permission denied/,
      );
      expect(
        await direct(
          asOwnerScope,
          sql`insert into client_erasures (client_id, erased_at, file_prefixes) values (${clientId}, now(), '{}')`,
        ),
      ).toMatch(/permission denied/);
      // Even the console cannot bring a client back: the values are gone.
      await expect(
        tx.transaction(async (inner) => {
          await inner.execute(sql`reset role`);
          await inner.execute(sql`update clients set deleted_at = null where id = ${clientId}`);
        }),
      ).rejects.toMatchObject({ cause: { constraint: "clients_erased_empty" } });
    });
  });

  it("waits for open orders and cases, for money that does not match and for the typed name", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const clientId = await planted(tx);
      const set = (query: ReturnType<typeof sql>) => rows(tx, query);
      const tryIt = (patch: Partial<ClientErasureRequest> = {}) =>
        code(erase(tx, owner, { clientId, ...patch }));

      for (const status of ["new_lead", "quote_sent", "visit_scheduled", "job_scheduled"]) {
        await set(
          sql`update orders set status = ${status}::order_status, lost_reason = null where client_id = ${clientId} and number <> 125 returning id`,
        );
        expect(await tryIt(), status).toBe("OPEN_ORDERS");
      }
      expect((await previewClientErasure(tx, owner, clientId)).openOrders).toHaveLength(1);
      await set(
        sql`update orders set status = 'lost', lost_reason = 'too_expensive' where client_id = ${clientId} and number <> 125 returning id`,
      );

      await set(
        sql`update cases set status = 'open', resolved_at = null, resolution = null where order_id = (select id from orders where number = 125) returning id`,
      );
      expect(await tryIt()).toBe("OPEN_CASES");
      expect((await previewClientErasure(tx, owner, clientId)).openCases).toEqual(["#0125"]);
      await set(
        sql`update cases set status = 'resolved', resolved_at = now(), resolution = 'ok' where order_id = (select id from orders where number = 125) returning id`,
      );

      // The bank reports a refund that does not fit its Pix: nobody has decided what it is yet.
      const payment = sql`(select id from payments where order_id = (select id from orders where number = 125) order by created_at limit 1)`;
      await set(
        sql`insert into payment_refund_clashes (payment_id, e2e_id, bank_refund_id, amount_cents, live_refunds_cents, detected_at)
            values (${payment}, 'E00000000202612201200abcdefghC31', 'D1', 100, 0, now()) returning id`,
      );
      expect(await tryIt()).toBe("MONEY");
      expect((await previewClientErasure(tx, owner, clientId)).moneyOrders).toEqual(["#0125"]);
      await set(sql`delete from payment_refund_clashes returning id`);
      // A Pix on the client's old QR code waits in «Pix без заказа».
      const stray = sql`(select id from payments where txid like 'PLANTED%')`;
      await set(
        sql`update unmatched_payments set resolved_at = null, resolved_by = null where payment_id = ${stray} returning id`,
      );
      expect(await tryIt()).toBe("MONEY");
      expect((await previewClientErasure(tx, owner, clientId)).moneyOrders).toEqual(["#0125"]);
      await set(
        sql`update unmatched_payments set resolved_at = now(), resolved_by = ${owner} where payment_id = ${stray} returning id`,
      );
      expect((await previewClientErasure(tx, owner, clientId)).moneyOrders).toEqual([]);

      // Marked paid by hand with less money than agreed: the owner has to say it is settled.
      await set(
        sql`update orders set final_amount_cents = final_amount_cents + 5000, paid_override_by = ${owner}, paid_override_reason = 'Desconto combinado' where number = 125 returning id`,
      );
      expect(await tryIt()).toBe("MONEY");
      expect((await previewClientErasure(tx, owner, clientId)).moneyOrders).toEqual(["#0125"]);

      expect(await tryIt({ moneySettled: true, typedName: "Zuleide" })).toBe("NAME");
      expect(await tryIt({ clientId: randomUUID() })).toBe("NOT_FOUND");
      expect((await leaks(tx)).length).toBeGreaterThan(0);
      expect(await tryIt({ moneySettled: true, typedName: " zuleide  QUARTZO " })).toBe("erased");
      expect(await leaks(tx)).toEqual([]);
    });
  });

  it("writes nothing new about an erased client: no message, order, case or reopened order", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const clientId = await planted(tx);
      await erase(tx, owner, { clientId });
      const [lost] = await rows<{ number: number }>(
        tx,
        sql`select number from orders where client_id = ${clientId} and status = 'lost'`,
      );
      for (const statement of [
        sql`insert into message_queue (client_id, kind, rendered_text, wa_link) values (${clientId}, 'service', 'Olá', 'https://wa.me/55')`,
        sql`insert into leads (client_id, source, first_message_at, status) values (${clientId}, 'other', now(), 'open')`,
        sql`insert into orders (client_id, city_id, title, status) select id, city_id, 'x', 'new_lead' from clients where id = ${clientId}`,
      ])
        await expect(
          tx.transaction(async (inner) => {
            await setRowScope(inner, systemScope);
            await inner.execute(statement);
          }),
        ).rejects.toMatchObject({ cause: { message: "nothing is added for an erased client" } });
      await expect(
        withAudit(tx, contextOf(owner, "owner"), (inner, audit) =>
          openCase(inner, audit, owner, {
            orderNumber: "#0125",
            draft: { type: "warranty", description: "O suporte soltou da parede" },
          }),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        withAudit(tx, contextOf(owner, "owner"), (inner, audit) =>
          moveOrder(
            inner,
            audit,
            // Never asked: the move is refused before the bank.
            null as never,
            owner,
            {
              orderNumber: `#${String(lost!.number).padStart(4, "0")}`,
              draft: { from: "lost", to: "new_lead" },
            },
          ),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  it("books a Pix an erased client pays on an old QR code, without the payer's name", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const clientId = await planted(tx);
      const txid = "OLDQRC3000000000000000000001";
      await rows(
        tx,
        sql`insert into pix_charges (order_id, txid, amount_cents, expires_at)
            select id, ${txid}, 7000, now() + interval '1 day' from orders where client_id = ${clientId} and status = 'lost' returning id`,
      );
      await erase(tx, owner, { clientId });
      const outcome = await bookPix(
        tx,
        systemContext("webhook"),
        {
          e2eId: "E00000000202612211200abcdefghC32",
          txid,
          amountCents: 7_000,
          paidAt: new Date("2026-12-21T15:00:00Z"),
          pixKey: null,
          payerInfo: null,
          payerNameMasked: "Zuleide Q.",
          refunds: [],
        },
        { provider: "mock", source: "webhook" },
      );
      // The money is neither refused nor lost: it waits for the owner, as on any closed order.
      expect(outcome).toMatchObject({ kind: "unmatched", reason: "charge_closed" });
      const [booked] = await rows(
        tx,
        sql`select p.amount_cents::int as cents, p.payer_name_masked, l.description, l.amount_cents::int as income
              from payments p join ledger_entries l on l.payment_id = p.id where p.txid = ${txid}`,
      );
      expect(booked).toEqual({
        cents: 7_000,
        payer_name_masked: null,
        description: "Pix без заказа",
        income: 7_000,
      });
      expect(await leaks(tx)).toEqual([]);
    });
  });

  it("empties the client's folders in the storage, orphans included, and nobody else's", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const clientId = await planted(tx);
      await erase(tx, owner, { clientId });
      const folders = await foldersOf(tx, clientId);
      expect(folders.some((f) => f.startsWith("jobs/"))).toBe(true);
      expect(folders.some((f) => f.startsWith("quotes/"))).toBe(true);

      const storage = new MemoryFileStorage();
      const bytes = Uint8Array.of(1);
      for (const folder of folders) {
        await storage.put(`${folder}listed.webp`, bytes, "image/webp");
        // An upload whose transaction failed: in the storage, in no table.
        await storage.put(`${folder}measurements/orphan.webp`, bytes, "image/webp");
      }
      const others = [
        `jobs/${randomUUID()}/after/a.webp`,
        `ledger/${randomUUID()}.pdf`,
        "audit/2026-12-01.csv",
      ];
      for (const key of others) await storage.put(key, bytes, "image/webp");

      const context = contextOf(owner, "owner");
      const result = await eraseClientFiles(tx, storage, context, clientId);
      expect(result).toEqual({ done: 1, files: folders.length * 2, failed: 0 });
      expect([...storage.files.keys()].sort()).toEqual([...others].sort());
      const [erasure] = await rows(
        tx,
        sql`select files_erased, files_erased_at is not null as done, erased_by from client_erasures where client_id = ${clientId}`,
      );
      expect(erasure).toEqual({ files_erased: folders.length * 2, done: true, erased_by: owner });
      // A second run finds nothing left to do.
      expect(await eraseClientFiles(tx, storage, context)).toEqual({ done: 0, files: 0, failed: 0 });
    });
  });

  it("keeps the files for the hourly job when the storage does not answer", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const clientId = await planted(tx);
      await erase(tx, owner, { clientId });
      const [folder] = await foldersOf(tx, clientId);
      const storage = new MemoryFileStorage();
      await storage.put(`${folder}a.webp`, Uint8Array.of(1), "image/webp");
      const down = vi.spyOn(storage, "delete").mockRejectedValue(new Error(`refused ${folder}a.webp`));
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const info = vi.spyOn(console, "log").mockImplementation(() => undefined);
      try {
        const run = () =>
          clientFilesEraseJob(() => storage).run({
            db: tx as never,
            data: {},
            attempt: 1,
            signal: new AbortController().signal,
          });
        await expect(run()).rejects.toThrow(/still in the storage/);
        // The log names the client's id only.
        expect(JSON.stringify(logged.mock.calls)).not.toContain(folder);
        down.mockRestore();
        await run();
        expect(storage.files.size).toBe(0);
        // Nothing to do, and no storage set up at all: both quiet.
        await run();
        await clientFilesEraseJob(() => null).run({
          db: tx as never,
          data: {},
          attempt: 1,
          signal: new AbortController().signal,
        });
      } finally {
        logged.mockRestore();
        info.mockRestore();
      }
    });
  });

  it("every place linked to a client is decided on: a new one fails here until docs/LGPD.md and the erasure know it", async () => {
    await inWorld(async (tx) => {
      const linked = await rows<{ place: string }>(
        tx,
        sql`with recursive linked(rel) as (
              select 'clients'::regclass::oid
              union
              select c.conrelid from pg_constraint c join linked l on c.confrelid = l.rel where c.contype = 'f')
            select a.attrelid::regclass || '.' || a.attname as place
              from linked l
              join pg_attribute a on a.attrelid = l.rel and a.attnum > 0 and not a.attisdropped
             where a.atttypid in ('text'::regtype, 'text[]'::regtype, 'varchar'::regtype, 'json'::regtype,
                                  'jsonb'::regtype, 'bytea'::regtype)
             order by 1`,
      );
      expect(linked.map((r) => r.place).sort()).toEqual([...ERASED, ...CLEANED, ...KEPT].sort());
    });
  });
});
