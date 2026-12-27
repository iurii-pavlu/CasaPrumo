import { desc, eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import {
  auditContextFromRequest,
  recordAuditEvent,
  systemContext,
  withAudit,
  type DbExecutor,
} from "@/server/audit";
import { setRowScope, systemScope } from "@/server/access/rows";
import { setClientPartner } from "@/server/partners/links";
import { booksSummaryRu, checkBooks } from "@/server/finance/books-check";
import { alertBooksMismatch, booksCheckJob } from "@/server/jobs/books-check";
import type { JobContext } from "@/server/jobs/types";
import { databaseUrl } from "../db/helpers";

// S4 of the money-path review (B-47) on a real PostgreSQL: the nightly comparisons of payments,
// payouts and commissions with the books, on a small set of books that agree, then each broken.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

async function rolledBack(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

const one = async (tx: DbExecutor, query: ReturnType<typeof sql>) =>
  String(((await tx.execute(query)).rows[0] as { id: string }).id);

/** An order paid by card with its income, an installer's paid payout and a partner's paid commission. */
async function books(tx: DbExecutor) {
  const installer = await one(
    tx,
    sql`insert into users (name, email, role, status) values ('Mestre', 'mestre@books.example', 'installer', 'active') returning id`,
  );
  const city = await one(
    tx,
    sql`insert into cities (code, slug, name) values ('TST', 'test', 'Test') returning id`,
  );
  const client = await one(
    tx,
    sql`insert into clients (name, phone_e164, city_id) values ('Cliente', '+5547900000002', ${city}) returning id`,
  );
  const order = async () =>
    one(
      tx,
      sql`insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at)
          values (${client}, ${city}, 'Teste', 'paid', 100000, '2026-12-10T15:00:00Z') returning id`,
    );
  const a = await order();
  const payment = await one(
    tx,
    sql`insert into payments (order_id, method, amount_cents, paid_at, status)
        values (${a}, 'card', 100000, '2026-12-10T15:00:00Z', 'confirmed') returning id`,
  );
  const income = await one(
    tx,
    sql`insert into ledger_entries (type, category, amount_cents, date, description, order_id, payment_id, method)
        values ('income', 'services', 100000, '2026-12-10', 'Заказ', ${a}, ${payment}, 'card') returning id`,
  );
  const payout = await one(
    tx,
    sql`insert into payouts (user_id, period_start, period_end, due_on, amount_cents, status, paid_at, method)
        values (${installer}, '2026-12-01', '2026-12-15', '2026-12-20', 30000, 'paid', '2026-12-20T15:00:00Z', 'pix') returning id`,
  );
  await tx.execute(sql`insert into order_installers (order_id, user_id) values (${a}, ${installer})`);
  await tx.execute(
    sql`insert into payout_accruals (payout_id, order_id, user_id, base_cents, rate_bp, amount_cents)
        values (${payout}, ${a}, ${installer}, 100000, 3000, 30000)`,
  );
  const payoutExpense = await one(
    tx,
    sql`insert into ledger_entries (type, category, amount_cents, date, description, payout_id, method)
        values ('expense', 'payouts', 30000, '2026-12-20', 'Выплата', ${payout}, 'pix') returning id`,
  );
  const partner = await one(
    tx,
    sql`insert into partners (name, type) values ('Parceiro', 'architect') returning id`,
  );
  const commissionExpense = await one(
    tx,
    sql`insert into ledger_entries (type, category, amount_cents, date, description, method)
        values ('expense', 'payouts', 10000, '2026-12-20', 'Комиссия', 'pix') returning id`,
  );
  const commission = await one(
    tx,
    sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, status, paid_at, method, ledger_entry_id)
        values (${partner}, ${a}, 100000, 1000, 10000, 'paid', '2026-12-20T15:00:00Z', 'pix', ${commissionExpense}) returning id`,
  );
  return {
    a,
    order,
    client,
    installer,
    partner,
    payment,
    income,
    payout,
    payoutExpense,
    commissionExpense,
    commission,
  };
}

describe("nightly books check (B-47 S4)", () => {
  it("finds nothing when the books agree", () =>
    rolledBack(async (tx) => {
      await books(tx);
      expect(await checkBooks(tx)).toEqual({
        ok: true,
        total: 0,
        issues: [],
        byKind: {},
        counted: {
          payments: 1,
          refunds: 0,
          payouts: 1,
          commissionExpenses: 1,
          commissions: 1,
          paidOrders: 1,
        },
      });
    }));

  it("names each kind of difference by its row", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const kinds = async () => (await checkBooks(tx)).issues;

      // An income of another amount: the payment is no longer income exactly once.
      await tx.execute(sql`update ledger_entries set amount_cents = 99000 where id = ${b.income}`);
      expect(await kinds()).toEqual([{ kind: "payment_income", id: b.payment }]);
      await tx.execute(sql`update ledger_entries set amount_cents = 100000 where id = ${b.income}`);

      // An order's income with no payment (order income is never typed by hand).
      const stray = await one(
        tx,
        sql`insert into ledger_entries (type, category, amount_cents, date, description, order_id)
            values ('income', 'measurementVisit', 15000, '2026-12-10', 'Замер', ${b.a}) returning id`,
      );
      expect(await kinds()).toEqual([{ kind: "payment_income", id: stray }]);
      // Other income typed by hand is allowed.
      await tx.execute(sql`update ledger_entries set order_id = null where id = ${stray}`);
      expect(await kinds()).toEqual([]);

      // A payout above its accruals, then its expense deleted.
      await tx.execute(sql`update payouts set amount_cents = 31000 where id = ${b.payout}`);
      expect(await kinds()).toEqual([
        { kind: "payout_accruals", id: b.payout },
        { kind: "payout_expense", id: b.payout },
      ]);
      await tx.execute(sql`update payouts set amount_cents = 30000 where id = ${b.payout}`);
      await tx.execute(sql`update ledger_entries set deleted_at = now() where id = ${b.payoutExpense}`);
      expect(await kinds()).toEqual([{ kind: "payout_expense", id: b.payout }]);
      await tx.execute(sql`update ledger_entries set deleted_at = null where id = ${b.payoutExpense}`);

      // The expense that paid a commission, of another amount.
      await tx.execute(sql`update ledger_entries set amount_cents = 12000 where id = ${b.commissionExpense}`);
      expect(await kinds()).toEqual([{ kind: "commission_expense", id: b.commissionExpense }]);
      await tx.execute(sql`update ledger_entries set amount_cents = 10000 where id = ${b.commissionExpense}`);

      // A paid order with no money, then with the owner's override.
      const unpaid = await b.order();
      expect(await kinds()).toEqual([{ kind: "order_paid", id: unpaid }]);
      const owner = await one(
        tx,
        sql`insert into users (name, email, role, status) values ('Dono', 'dono@books.example', 'owner', 'active') returning id`,
      );
      await tx.execute(
        sql`update orders set paid_override_by = ${owner}, paid_override_reason = 'Dinheiro em mãos' where id = ${unpaid}`,
      );
      expect(await kinds()).toEqual([]);
    }));

  it("finds a payout expense with no payout behind it", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const kinds = async () => (await checkBooks(tx)).issues;
      const stray = await one(
        tx,
        sql`insert into ledger_entries (type, category, amount_cents, date, description, method)
            values ('expense', 'payouts', 5000, '2026-12-20', 'Выплата', 'pix') returning id`,
      );
      expect(await kinds()).toEqual([{ kind: "orphan_expense", id: stray }]);
      // Named after a payout that is still due: not paid, so still no payout behind it.
      const due = await one(
        tx,
        sql`insert into payouts (user_id, period_start, period_end, due_on, amount_cents, status)
            values (${b.installer}, '2026-12-16', '2026-12-31', '2027-01-05', 0, 'due') returning id`,
      );
      await tx.execute(sql`update ledger_entries set payout_id = ${due} where id = ${stray}`);
      expect(await kinds()).toEqual([{ kind: "orphan_expense", id: stray }]);
      await tx.execute(sql`update ledger_entries set deleted_at = now() where id = ${stray}`);
      expect(await kinds()).toEqual([]);
    }));

  it("finds a wrong, short or missing partner commission before it is paid", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const kinds = async () => (await checkBooks(tx)).issues;
      await tx.execute(
        sql`update partners set status = 'active', commission_bp = 1000, contract_since = '2026-01-01' where id = ${b.partner}`,
      );
      await tx.execute(sql`update clients set partner_id = ${b.partner} where id = ${b.client}`);
      expect(await kinds()).toEqual([]);

      // A paid accrual of another amount than its rate: the row and the order's total.
      await tx.execute(sql`update partner_commissions set amount_cents = 9000 where id = ${b.commission}`);
      expect(await kinds()).toEqual([
        { kind: "commission_expense", id: b.commissionExpense },
        { kind: "commission_amount", id: b.commission },
        { kind: "commission_amount", id: b.a },
      ]);
      await tx.execute(sql`update partner_commissions set amount_cents = 10000 where id = ${b.commission}`);

      // A partner's order the owner marked paid by hand, with R$ 600 of R$ 1.000 received so far.
      const c = await b.order();
      const owner = await one(
        tx,
        sql`insert into users (name, email, role, status) values ('Dono', 'dono@books.example', 'owner', 'active') returning id`,
      );
      await tx.execute(
        sql`update orders set paid_override_by = ${owner}, paid_override_reason = 'Resto em janeiro' where id = ${c}`,
      );
      // No accrual and nothing in the journal about why.
      expect(await kinds()).toEqual([{ kind: "commission_missing", id: c }]);
      const pay = async (cents: number) => {
        const id = await one(
          tx,
          sql`insert into payments (order_id, method, amount_cents, paid_at, status)
              values (${c}, 'cash', ${cents}, '2026-12-12T15:00:00Z', 'confirmed') returning id`,
        );
        await tx.execute(
          sql`insert into ledger_entries (type, category, amount_cents, date, description, order_id, payment_id, method)
              values ('income', 'services', ${cents}, '2026-12-12', 'Заказ', ${c}, ${id}, 'cash')`,
        );
        return id;
      };
      await pay(60000);
      const accrual = await one(
        tx,
        sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents)
            values (${b.partner}, ${c}, 60000, 1000, 6000) returning id`,
      );
      expect(await kinds()).toEqual([]);

      // A base above the money the order received.
      await tx.execute(
        sql`update partner_commissions set base_cents = 70000, amount_cents = 7000 where id = ${accrual}`,
      );
      expect(await kinds()).toEqual([
        { kind: "commission_amount", id: accrual },
        { kind: "commission_amount", id: c },
      ]);
      await tx.execute(
        sql`update partner_commissions set base_cents = 60000, amount_cents = 6000 where id = ${accrual}`,
      );

      // The rest arrives and its top-up is lost; then it is there.
      const late = await pay(40000);
      expect(await kinds()).toEqual([{ kind: "commission_amount", id: c }]);
      await tx.execute(
        sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, kind, payment_id)
            values (${b.partner}, ${c}, 40000, 1000, 4000, 'top_up', ${late})`,
      );
      expect(await kinds()).toEqual([]);
      // The owner's correction is his: not compared.
      await tx.execute(
        sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, kind, reason)
            values (${b.partner}, ${c}, 100000, 1000, -500, 'correction', 'Acordo com o parceiro')`,
      );
      expect(await kinds()).toEqual([]);

      // A paid partner order that earned nothing is fine when the journal says why.
      const d = await b.order();
      await tx.execute(
        sql`update orders set paid_override_by = ${owner}, paid_override_reason = 'Dinheiro em mãos' where id = ${d}`,
      );
      expect(await kinds()).toEqual([{ kind: "commission_missing", id: d }]);
      await recordAuditEvent(tx, systemContext("job"), {
        section: "partners",
        action: "update",
        entityType: "order",
        entityId: d,
        summaryRu: "Заказ оплачен, комиссия партнёру не начислена: деньги не получены",
        diff: { after: { partnerId: b.partner, reason: "not_received" } },
      });
      expect(await kinds()).toEqual([]);
    }));

  it("raises nothing for an order paid before its client was linked to the partner", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      await tx.execute(
        sql`update partners set status = 'active', commission_bp = 1000, contract_since = '2026-01-01' where id = ${b.partner}`,
      );
      const owner = await one(
        tx,
        sql`insert into users (name, email, role, status) values ('Dono', 'dono@books.example', 'owner', 'active') returning id`,
      );
      const city = await one(tx, sql`select city_id as id from clients where id = ${b.client}`);
      const later = await one(
        tx,
        sql`insert into clients (name, phone_e164, city_id) values ('Depois', '+5547900000003', ${city}) returning id`,
      );
      // Paid on 10/12 by hand while the client had no partner: nothing owed, nothing journalled.
      const before = await one(
        tx,
        sql`insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at, paid_override_by, paid_override_reason)
            values (${later}, ${city}, 'Antes', 'paid', 50000, '2026-12-10T15:00:00Z', ${owner}, 'Dinheiro em mãos') returning id`,
      );
      expect(await checkBooks(tx)).toMatchObject({ ok: true });
      // The owner links the client to the partner today.
      const ctx = auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
        actorType: "user",
        actorId: owner,
        actorRole: "owner",
      });
      await withAudit(tx, ctx, (inner, audit) =>
        setClientPartner(inner, audit, owner, later, b.partner, null),
      );
      await setRowScope(tx, systemScope);
      expect(await checkBooks(tx)).toMatchObject({ ok: true });
      // A later paid order of the same client with neither an accrual nor a reason is still found.
      const after = await one(
        tx,
        sql`insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at, paid_override_by, paid_override_reason)
            values (${later}, ${city}, 'Depois', 'paid', 50000, now() + interval '1 hour', ${owner}, 'Dinheiro em mãos') returning id`,
      );
      expect((await checkBooks(tx)).issues).toEqual([{ kind: "commission_missing", id: after }]);
      expect(before).not.toBe(after);
    }));

  it("counts every difference by kind, also past the 50 it names", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      // 60 confirmed card payments of the paid order with no income, and one payout off its accruals.
      await tx.execute(
        sql`insert into payments (order_id, method, amount_cents, paid_at, status)
            select ${b.a}, 'card', 100, '2026-12-10T15:00:00Z', 'confirmed' from generate_series(1, 60)`,
      );
      await tx.execute(sql`update payouts set amount_cents = 30001 where id = ${b.payout}`);
      const check = await checkBooks(tx);
      expect(check.total).toBe(62);
      expect(check.issues).toHaveLength(50);
      expect(check.byKind).toEqual({ payment_income: 60, payout_accruals: 1, payout_expense: 1 });
      expect(booksSummaryRu(check)).toMatch(
        /^Сверка книг: расхождений 62 \(платёж без своего дохода: 60; выплата мастеру не равна начислениям: 1; выплата мастеру без расхода: 1; в журнале названы первые 50 записей\)/,
      );
    }));

  it("queues the owner's message through the real alert, not urgent", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      await tx.execute(
        sql`insert into users (name, email, role, status) values ('Dono', 'dono@books.example', 'owner', 'active')`,
      );
      await tx.execute(sql`delete from ledger_entries where id = ${b.income}`);
      await booksCheckJob(alertBooksMismatch).run({
        db: tx,
        data: {},
        attempt: 1,
        signal: new AbortController().signal,
      } as unknown as JobContext);
      const [row] = await tx
        .select()
        .from(schema.notificationOutbox)
        .where(eq(schema.notificationOutbox.eventType, "booksMismatch"));
      expect(row).toMatchObject({ urgent: false, entityType: "ledger_entries", status: "pending" });
      expect((row!.texts as Record<string, string>).ru).toContain("расхождений: 1");
    }));

  it("journals every night and alerts the owner only on a difference", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const alerts: number[] = [];
      const job = booksCheckJob((check) => {
        alerts.push(check.total);
      });
      const run = () =>
        job.run({
          db: tx,
          data: {},
          attempt: 1,
          signal: new AbortController().signal,
        } as unknown as JobContext);
      const last = async () =>
        (
          await tx
            .select()
            .from(schema.auditEvents)
            .where(eq(schema.auditEvents.action, "books_check"))
            .orderBy(desc(schema.auditEvents.seq))
            .limit(1)
        )[0]!;

      await run();
      expect((await last()).summaryRu).toBe(
        "Сверка книг: всё сходится (1 платежей, 0 возвратов, 1 выплат мастерам, 1 выплат партнёрам, 1 комиссий, 1 оплаченных заказов)",
      );
      expect(alerts).toEqual([]);

      await tx.execute(sql`delete from ledger_entries where id = ${b.income}`);
      await run();
      const entry = await last();
      expect(entry.summaryRu).toMatch(/^Сверка книг: расхождений 1 \(платёж без своего дохода: 1\)/);
      expect(entry).toMatchObject({ section: "finance", result: "error", errorCode: "BOOKS_MISMATCH" });
      expect(alerts).toEqual([1]);
    }));

  // S1f: refunds pass when kept with their minus line, and every broken shape shows.
  const ownerOf = (tx: DbExecutor) =>
    one(
      tx,
      sql`insert into users (name, email, role, status) values ('Dono', 'dono@books.example', 'owner', 'active') returning id`,
    );
  /** The owner's refund of a payment, decided at once, with its minus line on its São Paulo day. */
  async function refund(
    tx: DbExecutor,
    owner: string,
    payment: string,
    order: string | null,
    cents: number,
    action: "none" | "await_payment",
  ) {
    const id = await one(
      tx,
      sql`insert into payment_refunds (payment_id, order_id, amount_cents, refunded_at, source, method,
            order_action, decided_by, decided_at, reason, recorded_by, created_at)
          values (${payment}, ${order}, ${cents}, '2026-12-22T02:00:00Z', 'owner', 'cash', ${action}, ${owner},
            now() + interval '1 hour', 'Devolvido ao cliente', ${owner}, now() + interval '1 hour') returning id`,
    );
    // 02:00 UTC on the 22nd is still the 21st in São Paulo.
    const line = await one(
      tx,
      sql`insert into ledger_entries (type, category, amount_cents, date, description, order_id, refund_id, method)
          values ('income', 'services', ${-cents}, '2026-12-21', 'Возврат клиенту', ${order}, ${id}, 'cash') returning id`,
    );
    return { id, line };
  }

  it("passes a refund kept with its minus line, and finds a lost, moved, wrong or cancelled one (S1f)", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const owner = await ownerOf(tx);
      const issues = async () => (await checkBooks(tx)).issues;
      // The client paid R$ 200 too much by transfer and got it back in cash: the order still holds its R$ 1.000.
      const extra = await one(
        tx,
        sql`insert into payments (order_id, method, amount_cents, paid_at, status)
            values (${b.a}, 'transfer', 20000, '2026-12-11T15:00:00Z', 'confirmed') returning id`,
      );
      await tx.execute(
        sql`insert into ledger_entries (type, category, amount_cents, date, description, order_id, payment_id, method)
            values ('income', 'services', 20000, '2026-12-11', 'Заказ', ${b.a}, ${extra}, 'transfer')`,
      );
      const r = await refund(tx, owner, extra, b.a, 20000, "none");
      const check = await checkBooks(tx);
      expect(check.issues).toEqual([]);
      expect(check.counted.refunds).toBe(1);

      // The minus line on another day, then gone: the refund shows.
      await tx.execute(sql`update ledger_entries set date = '2026-12-22' where id = ${r.line}`);
      expect(await issues()).toEqual([{ kind: "payment_income", id: r.id }]);
      await tx.execute(sql`update ledger_entries set deleted_at = now() where id = ${r.line}`);
      expect(await issues()).toEqual([{ kind: "payment_income", id: r.id }]);
      await tx.execute(
        sql`update ledger_entries set date = '2026-12-21', deleted_at = null where id = ${r.line}`,
      );
      // A minus line of another amount (the database allows one live line per refund, below zero).
      await tx.execute(sql`update ledger_entries set amount_cents = -19000 where id = ${r.line}`);
      expect(await issues()).toEqual([{ kind: "payment_income", id: r.id }]);
      await tx.execute(sql`update ledger_entries set amount_cents = -20000 where id = ${r.line}`);

      // The owner cancels the refund but its minus line stays in the books.
      await tx.execute(
        sql`update payment_refunds set reversed_at = now(), reversed_by = ${owner},
              reversal_reason = 'Digitado por engano' where id = ${r.id}`,
      );
      expect(await issues()).toEqual([{ kind: "payment_income", id: r.line }]);
      await tx.execute(sql`update ledger_entries set deleted_at = now() where id = ${r.line}`);
      expect(await issues()).toEqual([]);
    }));

  it("checks a paid order and its partner commission against the money kept (S1f)", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const owner = await ownerOf(tx);
      const issues = async () => (await checkBooks(tx)).issues;
      await tx.execute(
        sql`update partners set status = 'active', commission_bp = 1000, contract_since = '2026-01-01' where id = ${b.partner}`,
      );
      await tx.execute(sql`update clients set partner_id = ${b.partner} where id = ${b.client}`);
      expect(await issues()).toEqual([]);

      // R$ 300 went back and the order still shows as paid with its whole commission: both show,
      // but not the accrual itself (its base was the money received when it was accrued).
      const r = await refund(tx, owner, b.payment, b.a, 30000, "await_payment");
      expect(await issues()).toEqual([
        { kind: "order_paid", id: b.a },
        { kind: "commission_amount", id: b.a },
      ]);

      // The amount reduced by the refund (S1b-2b) with its automatic correction of the commission.
      await tx.execute(sql`update payment_refunds set order_action = 'reduce_amount' where id = ${r.id}`);
      await tx.execute(sql`update orders set final_amount_cents = 70000 where id = ${b.a}`);
      await tx.execute(
        sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, kind, reason, refund_id)
            values (${b.partner}, ${b.a}, 70000, 1000, -3000, 'correction', 'Возврат клиенту', ${r.id})`,
      );
      expect(await issues()).toEqual([]);
    }));

  it("counts a top-up cancelled with its payment as gone, the owner's cancelled one as kept (S1f)", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const owner = await ownerOf(tx);
      const issues = async () => (await checkBooks(tx)).issues;
      const c = await b.order();
      await tx.execute(sql`update orders set status = 'partially_paid', paid_at = null where id = ${c}`);
      const pay = async (cents: number) => {
        const id = await one(
          tx,
          sql`insert into payments (order_id, method, amount_cents, paid_at, status)
              values (${c}, 'cash', ${cents}, '2026-12-12T15:00:00Z', 'confirmed') returning id`,
        );
        const line = await one(
          tx,
          sql`insert into ledger_entries (type, category, amount_cents, date, description, order_id, payment_id, method)
              values ('income', 'services', ${cents}, '2026-12-12', 'Заказ', ${c}, ${id}, 'cash') returning id`,
        );
        return { id, line };
      };
      await pay(60000);
      await tx.execute(
        sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents)
            values (${b.partner}, ${c}, 60000, 1000, 6000)`,
      );
      const late = await pay(40000);
      const topUp = await one(
        tx,
        sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, kind, payment_id)
            values (${b.partner}, ${c}, 40000, 1000, 4000, 'top_up', ${late.id}) returning id`,
      );
      expect(await issues()).toEqual([]);

      // The later payment was a mistake (S1a): cancelled, out of the books, its top-up cancelled with it.
      await tx.execute(
        sql`update payments set status = 'reversed', reversed_at = now(), reversed_by = ${owner},
              reversal_reason = 'Pagamento errado' where id = ${late.id}`,
      );
      await tx.execute(sql`update ledger_entries set deleted_at = now() where id = ${late.line}`);
      await tx.execute(
        sql`update partner_commissions set status = 'cancelled', cancelled_by_payment_id = ${late.id} where id = ${topUp}`,
      );
      expect(await issues()).toEqual([]);

      // The same top-up cancelled by the owner still counts, as topUpPartnerCommission counts it.
      await tx.execute(
        sql`update partner_commissions set cancelled_by_payment_id = null where id = ${topUp}`,
      );
      expect(await issues()).toEqual([{ kind: "commission_amount", id: c }]);
    }));

  it("lists an overpayment the owner has not decided for 30 days (S1c)", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const overpaid = async (days: number) =>
        one(
          tx,
          sql`insert into overpayments (order_id, kind, user_id, payment_id, paid_cents, amount_cents, created_at)
              values (${b.a}, 'installer', ${b.installer}, ${b.payment}, 30000, 30000, now() - make_interval(days => ${days}))
              returning id`,
        );
      const old = await overpaid(31);
      // A closed one is settled: a newer open one for the same share may follow it.
      await tx.execute(
        sql`update overpayments set status = 'closed', reason = 'заказ оплачен снова' where id = ${old}`,
      );
      const recent = await overpaid(29);
      expect((await checkBooks(tx)).byKind.overpayment_open ?? 0).toBe(0);
      await tx.execute(
        sql`update overpayments set created_at = now() - interval '31 days' where id = ${recent}`,
      );
      const check = await checkBooks(tx);
      expect(check.byKind.overpayment_open).toBe(1);
      expect(check.issues).toContainEqual({ kind: "overpayment_open", id: recent });
    }));

  it("lists a bank refund the owner has not decided for 7 days (S1f)", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const bankRefund = async (key: string, days: number) =>
        one(
          tx,
          sql`insert into payment_refunds (payment_id, order_id, amount_cents, refunded_at, source, bank_refund_id)
              values (${b.payment}, ${b.a}, 1000, now() - make_interval(days => ${days}), 'bank', ${key}) returning id`,
        );
      await bankRefund("D-recent", 6);
      const old = await bankRefund("D-old", 8);
      // The server's own «none» (a refund with nothing to decide) has no person and no time: decided.
      const settled = await bankRefund("D-none", 9);
      await tx.execute(sql`update payment_refunds set order_action = 'none' where id = ${settled}`);
      const check = await checkBooks(tx);
      // Not decided, no minus line yet: the money check lists both refunds; the age check only the old one.
      expect(check.byKind.refund_undecided).toBe(1);
      expect(check.issues).toContainEqual({ kind: "refund_undecided", id: old });
      expect(check.issues).not.toContainEqual({ kind: "refund_undecided", id: settled });
    }));

  it("lists a bank refund that waits as a clash for 7 days (S1d)", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const clash = async (key: string, days: number) =>
        one(
          tx,
          sql`insert into payment_refund_clashes (payment_id, e2e_id, bank_refund_id, amount_cents, live_refunds_cents, detected_at)
              values (${b.payment}, 'E00000000202612271500CLASH00001', ${key}, 1000, 45000, now() - make_interval(days => ${days}))
              returning id`,
        );
      await clash("D-recent", 6);
      const old = await clash("D-old", 8);
      const check = await checkBooks(tx);
      expect(check.byKind.refund_clash).toBe(1);
      expect(check.issues).toContainEqual({ kind: "refund_clash", id: old });
    }));

  it("a paid commission whose payment was cancelled and recorded again is clean once the order is paid again (S1f)", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const owner = await ownerOf(tx);
      await tx.execute(
        sql`update partners set status = 'active', commission_bp = 1000, contract_since = '2026-01-01' where id = ${b.partner}`,
      );
      await tx.execute(sql`update clients set partner_id = ${b.partner} where id = ${b.client}`);
      // The card payment was typed on the wrong day: cancelled (S1a), its income gone, and typed
      // again an hour later. The partner's commission was already paid and stays.
      await tx.execute(
        sql`update payments set status = 'reversed', reversed_at = now() + interval '30 minutes',
              reversed_by = ${owner}, reversal_reason = 'Dia digitado errado' where id = ${b.payment}`,
      );
      await tx.execute(
        sql`update ledger_entries set deleted_at = now() + interval '30 minutes' where id = ${b.income}`,
      );
      const again = await one(
        tx,
        sql`insert into payments (order_id, method, amount_cents, paid_at, status, created_at)
            values (${b.a}, 'card', 100000, '2026-12-11T15:00:00Z', 'confirmed', now() + interval '1 hour') returning id`,
      );
      await tx.execute(
        sql`insert into ledger_entries (type, category, amount_cents, date, description, order_id, payment_id, method)
            values ('income', 'services', 100000, '2026-12-11', 'Заказ', ${b.a}, ${again}, 'card')`,
      );
      expect((await checkBooks(tx)).issues).toEqual([]);
    }));

  it("a partner's paid order whose accrual went with its payment needs a new one (S1f)", () =>
    rolledBack(async (tx) => {
      const b = await books(tx);
      const owner = await ownerOf(tx);
      await tx.execute(
        sql`update partners set status = 'active', commission_bp = 1000, contract_since = '2026-01-01' where id = ${b.partner}`,
      );
      await tx.execute(sql`update clients set partner_id = ${b.partner} where id = ${b.client}`);
      const c = await b.order();
      const first = await one(
        tx,
        sql`insert into payments (order_id, method, amount_cents, paid_at, status, reversed_at, reversed_by, reversal_reason)
            values (${c}, 'cash', 100000, '2026-12-12T15:00:00Z', 'reversed', now(), ${owner}, 'Pedido errado') returning id`,
      );
      const accrual = await one(
        tx,
        sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, status, cancelled_by_payment_id)
            values (${b.partner}, ${c}, 100000, 1000, 10000, 'cancelled', ${first}) returning id`,
      );
      const again = await one(
        tx,
        sql`insert into payments (order_id, method, amount_cents, paid_at, status)
            values (${c}, 'cash', 100000, '2026-12-13T15:00:00Z', 'confirmed') returning id`,
      );
      await tx.execute(
        sql`insert into ledger_entries (type, category, amount_cents, date, description, order_id, payment_id, method)
            values ('income', 'services', 100000, '2026-12-13', 'Заказ', ${c}, ${again}, 'cash')`,
      );
      // Paid again and no new accrual: the money the partner is owed is missing.
      expect((await checkBooks(tx)).issues).toEqual([{ kind: "commission_missing", id: c }]);
      // An accrual the owner cancelled himself still counts as handled.
      await tx.execute(
        sql`update partner_commissions set cancelled_by_payment_id = null where id = ${accrual}`,
      );
      expect((await checkBooks(tx)).issues).toEqual([]);
    }));
});
