import { sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { AccessDenied } from "@/server/access/errors";
import { rowScopeOf, setRowScope, type RowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit";
import { dbRepositories } from "@/server/repositories/db";
import { databaseUrl } from "../db/helpers";

// B-11 on a real PostgreSQL: the policies of migration 0013 limit the rows the
// app role (casaprumo_app) sees to the person named in the transaction. The
// owner login that seeds the data is not limited (it owns the tables).
// Acceptance (BACKEND §13): an installer cannot see another installer's job.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

/** Every table that has row-level security: migration 0013 and the ones added since. */
const RLS_TABLES = [
  "ad_csv_columns",
  "ad_spend_daily",
  "ai_visibility_prompts",
  "ai_visibility_runs",
  "bot_conversations",
  "bot_step_events",
  "campaigns",
  "cases",
  "checkins",
  "clients",
  "follow_ups",
  "jobs",
  "key_results",
  "leads",
  "ledger_entries",
  "measurement_sets",
  "measurements",
  "message_queue",
  "metric_events",
  "notification_outbox",
  "notification_rules",
  "objectives",
  "order_installers",
  "order_margins",
  "order_photo_consents",
  "orders",
  "overpayments",
  "partner_commissions",
  "partners",
  "pay_models",
  "payment_refund_clashes",
  "payment_refunds",
  "payments",
  "payout_accruals",
  "payout_adjustments",
  "payouts",
  "pix_charges",
  "quote_items",
  "quotes",
  "review_requests",
  "reviews",
  "server_metrics",
  "sprints",
  "stock_movements",
  "tasks",
  "tool_assignments",
  "unmatched_payments",
  "update_runs",
  "updater_requests",
  "updater_state",
];

/** Tables with one policy per command instead of a write policy for all of them (C-05). */
const PER_COMMAND: Record<string, string[]> = {
  sprints: ["delete", "insert", "read", "update"],
  objectives: ["delete", "insert", "read", "update"],
  key_results: ["delete", "insert", "read", "update"],
  // History: nobody changes or deletes a check-in.
  checkins: ["insert", "read"],
  // The event stream is only added to; closed to contractors (C-15).
  metric_events: ["insert", "read"],
};

interface People {
  owner: string;
  manager: string;
  accountant: string;
  installerA: string;
  installerB: string;
  contractorAds: string;
  /** Installer B, the manager, and B's job and order are added by the test: the demo has one installer and no manager. */
  jobB: string;
  orderB: string;
}

/**
 * Seeds the demo, adds a second installer with one order and one job, then
 * switches the transaction to the app role and runs `fn`. Always rolled back.
 */
async function asApp(fn: (tx: DbExecutor, people: People) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await seedDemo(tx);

      const byRole = async (role: string) =>
        (
          await tx.execute<{ id: string }>(
            sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
          )
        ).rows[0].id;
      const owner = await byRole("owner");
      const accountant = await byRole("accountant");
      const installerA = await byRole("installer");
      const contractorAds = (
        await tx.execute<{ id: string }>(
          sql`select id from users where role = 'contractor' and 'ads' = any(contractor_work) limit 1`,
        )
      ).rows[0].id;

      const installerB = (
        await tx.execute<{ id: string }>(
          sql`insert into users (name, email, role, status) values ('Mestre Dois', 'mestre.dois@test.example', 'installer', 'active') returning id`,
        )
      ).rows[0].id;
      // The demo team has no manager; add one.
      const manager = (
        await tx.execute<{ id: string }>(
          sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', 'manager', 'active') returning id`,
        )
      ).rows[0].id;
      const orderB = (
        await tx.execute<{ id: string }>(
          sql`insert into orders (client_id, city_id, title)
              select c.id, c.city_id, 'Pedido do mestre dois' from clients c where c.city_id is not null limit 1
              returning id`,
        )
      ).rows[0].id;
      await tx.execute(
        sql`insert into order_installers (order_id, user_id, share_bp) values (${orderB}, ${installerB}, 10000)`,
      );
      const jobB = (
        await tx.execute<{ id: string }>(
          sql`insert into jobs (order_id, installer_id, scheduled_at) values (${orderB}, ${installerB}, now()) returning id`,
        )
      ).rows[0].id;

      await tx.execute(sql`set local role casaprumo_app`);
      await fn(tx, { owner, manager, accountant, installerA, installerB, contractorAds, jobB, orderB });
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

/** Rows of `table` the current scope sees. */
async function count(tx: DbExecutor, table: string): Promise<number> {
  const { rows } = await tx.execute<{ n: string }>(sql.raw(`select count(*)::text as n from ${table}`));
  return Number(rows[0].n);
}

/** Runs `fn` in a savepoint under `scope`; the scope is gone after it. */
function as<T>(tx: DbExecutor, scope: RowScope, fn: (inner: DbExecutor) => Promise<T>): Promise<T> {
  return tx.transaction(async (inner) => {
    await setRowScope(inner, scope);
    return fn(inner);
  });
}

/** The PostgreSQL error code of `fn` (run in a savepoint), or null. */
async function codeOf(tx: DbExecutor, fn: (inner: DbExecutor) => Promise<unknown>): Promise<string | null> {
  try {
    await tx.transaction(async (inner) => {
      await fn(inner);
    });
    return null;
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    return cause?.code ?? (error as { code?: string }).code ?? "unknown";
  }
}

const person = (role: "owner" | "manager" | "accountant" | "installer" | "contractor", personId: string) =>
  rowScopeOf({ role, personId });

describe("row-level security (B-11)", () => {
  it("is on for exactly the expected tables, each with a read policy and its write policies", async () => {
    const { rows } = await db.execute<{ relname: string; policies: string[] }>(
      sql`select c.relname, array(select p.polname::text from pg_policy p where p.polrelid = c.oid order by 1) as policies
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
          order by c.relname`,
    );
    expect(rows.map((r) => r.relname)).toEqual(RLS_TABLES);
    for (const { relname, policies } of rows) {
      expect(policies, relname).toEqual(
        (PER_COMMAND[relname] ?? ["read", "write"]).map((command) => `${relname}_${command}`),
      );
    }
  });

  it("shows nothing when the transaction names no one (fails closed)", () =>
    asApp(async (tx) => {
      for (const table of ["jobs", "orders", "clients", "tasks", "payouts", "ledger_entries", "leads"])
        expect(await count(tx, table), table).toBe(0);
    }));

  it("shows nothing for a role name the policies do not know", () =>
    asApp(async (tx, p) => {
      await tx.execute(
        sql`select set_config('casaprumo.scope_role', 'superuser', true), set_config('casaprumo.scope_user', ${p.owner}, true)`,
      );
      expect(await count(tx, "orders")).toBe(0);
      expect(await count(tx, "jobs")).toBe(0);
      expect(await count(tx, "tasks")).toBe(0);
    }));

  it("lets an installer see only own jobs: not another installer's (BACKEND §13)", () =>
    asApp(async (tx, p) => {
      const all = await as(tx, { role: "system", personId: null }, (t) => count(t, "jobs"));
      expect(all).toBeGreaterThanOrEqual(2);

      const seenByA = await as(tx, person("installer", p.installerA), (t) =>
        t.execute<{ id: string; installer_id: string }>(sql`select id, installer_id from jobs`),
      );
      expect(seenByA.rows.length).toBe(all - 1);
      expect(seenByA.rows.every((r) => r.installer_id === p.installerA)).toBe(true);
      expect(seenByA.rows.map((r) => r.id)).not.toContain(p.jobB);

      const seenByB = await as(tx, person("installer", p.installerB), (t) =>
        t.execute<{ id: string }>(sql`select id from jobs`),
      );
      expect(seenByB.rows.map((r) => r.id)).toEqual([p.jobB]);

      // The orders, clients and order_installers rows follow the same line.
      await as(tx, person("installer", p.installerB), async (t) => {
        const orders = await t.execute<{ id: string }>(sql`select id from orders`);
        expect(orders.rows.map((r) => r.id)).toEqual([p.orderB]);
        expect(await count(t, "clients")).toBe(1);
        expect(await count(t, "order_installers")).toBe(1);
      });
      await as(tx, person("installer", p.installerA), async (t) => {
        const orders = await t.execute<{ id: string }>(sql`select id from orders`);
        expect(orders.rows.map((r) => r.id)).not.toContain(p.orderB);
      });
    }));

  it("keeps an installer out of sales, money and messages that are not theirs", () =>
    asApp(async (tx, p) => {
      await as(tx, person("installer", p.installerA), async (t) => {
        for (const table of [
          "leads",
          "partners",
          "quotes",
          "ledger_entries",
          "unmatched_payments",
          "message_queue",
        ])
          expect(await count(t, table), table).toBe(0);
        const payouts = await t.execute<{ user_id: string }>(sql`select user_id from payouts`);
        expect(payouts.rows.every((r) => r.user_id === p.installerA)).toBe(true);
        const tasks = await t.execute<{ assignee_id: string | null }>(sql`select assignee_id from tasks`);
        expect(tasks.rows.every((r) => r.assignee_id === p.installerA)).toBe(true);
      });
    }));

  it("stops an installer from changing or adding another installer's job", () =>
    asApp(async (tx, p) => {
      const touched = await as(tx, person("installer", p.installerA), (t) =>
        t.execute(sql`update jobs set photos_after = 5 where id = ${p.jobB}`),
      );
      expect(touched.rowCount).toBe(0);

      const code = await codeOf(tx, async (t) => {
        await setRowScope(t, person("installer", p.installerA));
        await t.execute(sql`insert into jobs (order_id, installer_id) values (${p.orderB}, ${p.installerB})`);
      });
      expect(code).toBe("42501");
    }));

  it("lets an installer change nothing directly: not own jobs, orders, clients or pay", () =>
    asApp(async (tx, p) => {
      const installerB = person("installer", p.installerB);
      // Start, Finish and the checklist go through a server service (B-21a), never straight to the table.
      const own = await as(tx, installerB, (t) =>
        t.execute(sql`update jobs set started_at = now() - interval '3 hours' where id = ${p.jobB}`),
      );
      expect(own.rowCount).toBe(0);
      const deleted = await as(tx, installerB, (t) => t.execute(sql`delete from jobs where id = ${p.jobB}`));
      expect(deleted.rowCount).toBe(0);

      // Installer A cannot put themselves on B's order (which would open B's order and client).
      expect(
        await codeOf(tx, async (t) => {
          await setRowScope(t, person("installer", p.installerA));
          await t.execute(
            sql`insert into order_installers (order_id, user_id, share_bp) values (${p.orderB}, ${p.installerA}, 1)`,
          );
        }),
      ).toBe("42501");
      // B cannot move own order to another client, change a client, or give themselves pay.
      const moved = await as(tx, installerB, (t) =>
        t.execute(
          sql`update orders set client_id = (select id from clients order by id desc limit 1) where id = ${p.orderB}`,
        ),
      );
      expect(moved.rowCount).toBe(0);
      const client = await as(tx, installerB, (t) => t.execute(sql`update clients set notes = 'x'`));
      expect(client.rowCount).toBe(0);
      expect(
        await codeOf(tx, async (t) => {
          await setRowScope(t, installerB);
          await t.execute(
            sql`insert into pay_models (user_id, type, params, effective_from) values (${p.installerB}, 'fixed', '{"monthlyCents": 99999999}', current_date)`,
          );
        }),
      ).toBe("42501");
      const payouts = await as(tx, person("installer", p.installerA), (t) =>
        t.execute(sql`update payouts set status = status`),
      );
      expect(payouts.rowCount).toBe(0);
    }));

  it("keeps the accountant read-only and the manager out of the books, also for writes", () =>
    asApp(async (tx, p) => {
      const accountant = person("accountant", p.accountant);
      expect(await as(tx, accountant, (t) => count(t, "orders"))).toBeGreaterThan(0);
      const changed = await as(tx, accountant, (t) => t.execute(sql`update orders set title = title`));
      expect(changed.rowCount).toBe(0);
      const ledger = await as(tx, accountant, (t) =>
        t.execute(sql`update ledger_entries set description = description`),
      );
      expect(ledger.rowCount).toBe(0);

      const manager = person("manager", p.manager);
      const orders = await as(tx, manager, (t) => t.execute(sql`update orders set title = title`));
      expect(orders.rowCount).toBeGreaterThan(0);
      const books = await as(tx, manager, (t) =>
        t.execute(sql`update ledger_entries set description = description`),
      );
      expect(books.rowCount).toBe(0);
    }));

  it("lets the accountant and an installer read own tasks but not change or add them", () =>
    asApp(async (tx, p) => {
      for (const who of [person("accountant", p.accountant), person("installer", p.installerA)]) {
        const changed = await as(tx, who, (t) => t.execute(sql`update tasks set status = status`));
        expect(changed.rowCount).toBe(0);
        expect(
          await codeOf(tx, async (t) => {
            await setRowScope(t, who);
            await t.execute(sql`insert into tasks (title_ru, assignee_id) values ('x', ${who.personId})`);
          }),
        ).toBe("42501");
      }
      const contractor = await as(tx, person("contractor", p.contractorAds), (t) =>
        t.execute(sql`update tasks set status = status`),
      );
      expect(contractor.rowCount).toBeGreaterThan(0);
    }));

  it("lets only the money triggers call the payment-state and refund checks", () =>
    asApp(async (tx, p) => {
      expect(
        await codeOf(tx, async (t) => {
          await setRowScope(t, person("owner", p.owner));
          await t.execute(sql`select order_payment_state_check(${p.orderB}::uuid)`);
        }),
      ).toBe("42501");
      expect(
        await codeOf(tx, async (t) => {
          await setRowScope(t, person("owner", p.owner));
          await t.execute(sql`select payment_refunds_check(${p.orderB}::uuid)`);
        }),
      ).toBe("42501");
    }));

  it("shows a contractor no clients, orders or jobs, and only own tasks", () =>
    asApp(async (tx, p) => {
      await as(tx, person("contractor", p.contractorAds), async (t) => {
        for (const table of [
          "clients",
          "orders",
          "jobs",
          "leads",
          "quotes",
          "payments",
          "payouts",
          "ledger_entries",
          "metric_events",
        ])
          expect(await count(t, table), table).toBe(0);
        const tasks = await t.execute<{ assignee_id: string | null }>(sql`select assignee_id from tasks`);
        expect(tasks.rows.length).toBeGreaterThan(0);
        expect(tasks.rows.every((r) => r.assignee_id === p.contractorAds)).toBe(true);
      });
    }));

  it("shows the manager every order but no books or payroll, and only own tasks", () =>
    asApp(async (tx, p) => {
      const allOrders = await as(tx, { role: "system", personId: null }, (t) => count(t, "orders"));
      const allTasks = await as(tx, { role: "system", personId: null }, (t) => count(t, "tasks"));
      await as(tx, person("manager", p.manager), async (t) => {
        expect(await count(t, "orders")).toBe(allOrders);
        expect(await count(t, "message_queue")).toBeGreaterThanOrEqual(0);
        for (const table of ["ledger_entries", "payouts", "pay_models", "partner_commissions"])
          expect(await count(t, table), table).toBe(0);
        const tasks = await t.execute<{ assignee_id: string | null }>(sql`select assignee_id from tasks`);
        expect(tasks.rows.every((r) => r.assignee_id === p.manager)).toBe(true);
      });
      // The owner sees every task.
      expect(await as(tx, person("owner", p.owner), (t) => count(t, "tasks"))).toBe(allTasks);
    }));

  it("shows a refund to the manager and the order's own installer, not to another installer or a contractor", () =>
    asApp(async (tx, p) => {
      // A refund of a payment of B's order, written as the payment service writes it.
      const refundId = await as(tx, { role: "system", personId: null }, async (t) => {
        const payment = await t.execute<{ id: string }>(
          sql`insert into payments (order_id, method, amount_cents, status, paid_at)
              values (${p.orderB}, 'cash', 10000, 'confirmed', now()) returning id`,
        );
        const refund = await t.execute<{ id: string }>(
          sql`insert into payment_refunds (payment_id, order_id, amount_cents, refunded_at, source, method, recorded_by, order_action, decided_by, decided_at, reason)
              values (${payment.rows[0].id}, ${p.orderB}, 4000, now(), 'owner', 'cash', ${p.owner}, 'await_payment', ${p.owner}, now(), 'Cliente desistiu do serviço')
              returning id`,
        );
        return refund.rows[0].id;
      });
      const seen = (scope: RowScope) =>
        as(tx, scope, (t) => t.execute<{ id: string }>(sql`select id from payment_refunds`)).then((r) =>
          r.rows.map((row) => row.id),
        );
      expect(await seen(person("owner", p.owner))).toContain(refundId);
      expect(await seen(person("accountant", p.accountant))).toContain(refundId);
      expect(await seen(person("manager", p.manager))).toContain(refundId);
      expect(await seen(person("installer", p.installerB))).toEqual([refundId]);
      expect(await seen(person("installer", p.installerA))).not.toContain(refundId);
      expect(await seen(person("contractor", p.contractorAds))).toEqual([]);
    }));

  it("shows the accountant the books but not the message queue", () =>
    asApp(async (tx, p) => {
      const ledger = await as(tx, { role: "system", personId: null }, (t) => count(t, "ledger_entries"));
      expect(ledger).toBeGreaterThan(0);
      await as(tx, person("accountant", p.accountant), async (t) => {
        expect(await count(t, "ledger_entries")).toBe(ledger);
        expect(await count(t, "message_queue")).toBe(0);
        expect(await count(t, "follow_ups")).toBe(0);
      });
    }));

  it("forgets the scope when the transaction ends, so a pooled connection does not carry it", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "select set_config('casaprumo.scope_role', 'owner', true), set_config('casaprumo.scope_user', $1, true)",
        ["00000000-0000-4000-8000-000000000001"],
      );
      await client.query("COMMIT");
      const { rows } = await client.query(
        "select coalesce(current_setting('casaprumo.scope_role', true), '') as role, coalesce(current_setting('casaprumo.scope_user', true), '') as person",
      );
      expect(rows[0]).toEqual({ role: "", person: "" });
    } finally {
      client.release();
    }
  });

  it("limits the repositories as well: an installer's Jobs are own, other sections refuse", () =>
    asApp(async (tx, p) => {
      const repos = dbRepositories(tx, person("installer", p.installerB));
      const data = await repos.jobs.load();
      expect(data.jobs.length).toBe(1);
      await expect(repos.orders.load()).rejects.toBeInstanceOf(AccessDenied);
      await expect(repos.finance.load()).rejects.toBeInstanceOf(AccessDenied);
    }));
});
