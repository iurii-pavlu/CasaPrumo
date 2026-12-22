import { desc, eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { DbExecutor } from "@/server/audit";
import { checkBooks } from "@/server/finance/books-check";
import { booksCheckJob } from "@/server/jobs/books-check";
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
  await tx.execute(
    sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, status, paid_at, method, ledger_entry_id)
        values (${partner}, ${a}, 100000, 1000, 10000, 'paid', '2026-12-20T15:00:00Z', 'pix', ${commissionExpense})`,
  );
  return { a, order, payment, income, payout, payoutExpense, commissionExpense };
}

describe("nightly books check (B-47 S4)", () => {
  it("finds nothing when the books agree", () =>
    rolledBack(async (tx) => {
      await books(tx);
      expect(await checkBooks(tx)).toEqual({
        ok: true,
        total: 0,
        issues: [],
        counted: { payments: 1, payouts: 1, commissionExpenses: 1, paidOrders: 1 },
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
        "Сверка книг: всё сходится (1 платежей, 1 выплат мастерам, 1 выплат партнёрам, 1 оплаченных заказов)",
      );
      expect(alerts).toEqual([]);

      await tx.execute(sql`delete from ledger_entries where id = ${b.income}`);
      await run();
      const entry = await last();
      expect(entry.summaryRu).toMatch(/^Сверка книг: расхождений 1 \(платёж без своего дохода: 1\)/);
      expect(entry).toMatchObject({ section: "finance", result: "error", errorCode: "BOOKS_MISMATCH" });
      expect(alerts).toEqual([1]);
    }));
});
