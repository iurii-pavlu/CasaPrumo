import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Role } from "@/demo/types";
import type { DbExecutor } from "@/server/audit";
import { agentRoleOf, reportingViews, viewsFor } from "@/server/reporting/registry";
import { queryMetrics } from "@/server/reporting/metrics";
import { ReportingError, runSqlReadonly } from "@/server/reporting/run-sql";
import { asOwner, inWorld } from "../installer/world";

// B-41a on a real PostgreSQL: the agents' reporting views (BACKEND §11.1) on the demo seed, read
// with `runSqlReadonly` as each role. A query runs read-only, as the requester's agent role and
// with their row scope: a view of another role, a table, a write or a change of scope is refused.

const ROLLBACK = new Error("rolled back on purpose");

/** `runSqlReadonly` inside the test's own transaction: a savepoint, rolled back afterwards. */
const inside = (tx: DbExecutor) => ({
  async transaction<T>(fn: (sp: DbExecutor) => Promise<T>): Promise<T> {
    let out: T | undefined;
    try {
      await tx.transaction(async (sp) => {
        out = await fn(sp);
        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) throw error;
    }
    return out as T;
  },
});

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const personOf = async (tx: DbExecutor, role: Role): Promise<string> => {
  const [found] = await rows<{ id: string }>(
    tx,
    sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
  );
  if (found) return found.id;
  return (
    await rows<{ id: string }>(
      tx,
      sql`insert into users (name, email, role, status) values (${`Teste ${role}`}, ${`${role}@test.example`}, ${role}, 'active') returning id`,
    )
  )[0]!.id;
};

const ask = (tx: DbExecutor, personId: string, query: string, maxRows?: number) =>
  runSqlReadonly(inside(tx), personId, query, { maxRows });

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ran";
  } catch (error) {
    if (error instanceof ReportingError) return error.code;
    throw error;
  }
};

describe("reporting views for the agents (B-41a)", () => {
  it("the grants of the views are the registry's, and the views belong to casaprumo_reporting", async () => {
    await inWorld(async (tx) => {
      const grants = await rows<{ grantee: string; view: string }>(
        tx,
        sql`select grantee, table_name as view from information_schema.role_table_grants
            where table_schema = 'reporting' and privilege_type = 'SELECT' and grantee like 'casaprumo\\_agent\\_%'
            order by 1, 2`,
      );
      const expected = reportingViews
        .flatMap((v) => v.roles.map((r) => ({ grantee: agentRoleOf(r), view: v.name })))
        .sort((a, b) => a.grantee.localeCompare(b.grantee) || a.view.localeCompare(b.view));
      expect(grants).toEqual(expected);
      const owners = await rows<{ viewname: string; viewowner: string }>(
        tx,
        sql`select viewname, viewowner from pg_views where schemaname = 'reporting' order by viewname`,
      );
      expect(owners.map((o) => o.viewname)).toEqual(reportingViews.map((v) => v.name).sort());
      expect(new Set(owners.map((o) => o.viewowner))).toEqual(new Set(["casaprumo_reporting"]));
      const barriers = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'reporting' and c.relkind = 'v' and not ('security_barrier=true' = any(coalesce(c.reloptions, '{}')))`,
      );
      expect(barriers[0]!.n).toBe(0);
      // No view returns contact data.
      const columns = await rows<{ column_name: string }>(
        tx,
        sql`select column_name from information_schema.columns where table_schema = 'reporting'`,
      );
      for (const forbidden of [
        "phone_e164",
        "email",
        "address",
        "name",
        "notes",
        "title",
        "description",
        "diff",
        "ip",
        "user_agent",
        "txid",
        "e2e_id",
        "location",
        "error",
        "s3_key",
      ])
        expect(columns.map((c) => c.column_name)).not.toContain(forbidden);
    });
  });

  it("each view matches the seed for the owner", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const count = async (table: string, where = "true") =>
        Number(
          (await rows<{ n: string }>(tx, sql.raw(`select count(*) as n from ${table} where ${where}`)))[0]!.n,
        );

      const leads = await ask(tx, owner, "select count(*)::int as n from reporting.v_leads");
      expect(leads.rows[0]!.n).toBe(await count("leads", "deleted_at is null"));
      expect(leads.rows[0]!.n).toBeGreaterThan(0);

      const orders = await ask(
        tx,
        owner,
        "select count(*)::int as n, coalesce(sum(final_amount_cents) filter (where status = 'paid'), 0)::bigint as paid from reporting.v_orders",
      );
      expect(orders.rows[0]!.n).toBe(await count("orders", "deleted_at is null"));
      const [paid] = await rows<{ s: string }>(
        tx,
        sql`select coalesce(sum(final_amount_cents), 0)::bigint as s from orders where status = 'paid' and deleted_at is null`,
      );
      expect(String(orders.rows[0]!.paid)).toBe(String(paid!.s));

      const quotes = await ask(
        tx,
        owner,
        "select count(*)::int as n, count(*) filter (where jsonb_array_length(items) > 0)::int as with_items, count(*) filter (where total_cents <> subtotal_cents + modifiers_cents + minimum_top_up_cents + travel_fee_cents)::int as wrong from reporting.v_quotes",
      );
      expect(quotes.rows[0]!.n).toBe(await count("quotes", "deleted_at is null"));
      expect(quotes.rows[0]!.with_items).toBeGreaterThan(0);
      expect(quotes.rows[0]!.wrong).toBe(0);

      const followUps = await ask(tx, owner, "select count(*)::int as n from reporting.v_follow_ups");
      expect(followUps.rows[0]!.n).toBe(await count("follow_ups"));

      const clients = await ask(
        tx,
        owner,
        "select count(*)::int as n, sum(orders)::int as orders from reporting.v_clients_agg",
      );
      expect(clients.rows[0]!.n).toBe(await count("clients", "deleted_at is null"));
      expect(clients.rows[0]!.orders).toBe(
        await count(
          "orders o join clients c on c.id = o.client_id",
          "o.deleted_at is null and c.deleted_at is null",
        ),
      );
    });
  });

  it("each role reads only its views, and only its own rows", async () => {
    await inWorld(async (tx, w) => {
      for (const role of ["owner", "manager", "installer", "contractor", "accountant"] as const) {
        const person = role === "installer" ? w.installerA : await personOf(tx, role);
        for (const view of reportingViews) {
          const result = await code(ask(tx, person, `select * from reporting.${view.name} limit 1`));
          expect([role, view.name, result]).toEqual([
            role,
            view.name,
            viewsFor(role).some((v) => v.name === view.name) ? "ran" : "NOT_ALLOWED",
          ]);
        }
      }
      // The installer sees only the orders of their own jobs.
      const own = await ask(
        tx,
        w.installerA,
        "select order_id from reporting.v_orders order by order_id",
        1000,
      );
      const expected = await rows<{ order_id: string }>(
        tx,
        sql`select distinct o.id as order_id from orders o join order_installers oi on oi.order_id = o.id
            where oi.user_id = ${w.installerA} and o.deleted_at is null order by 1`,
      );
      expect(own.rows).toEqual(expected);
      expect(own.rows.map((r) => r.order_id)).toContain(w.orderA);
      expect(own.rows.map((r) => r.order_id)).not.toContain(w.orderB);
    });
  });

  it("refuses tables, writes, a change of scope or role, two statements and an inactive person", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      expect(await code(ask(tx, owner, "select * from public.orders"))).toBe("NOT_ALLOWED");
      expect(await code(ask(tx, owner, "select * from orders"))).toBe("NOT_ALLOWED");
      expect(await code(ask(tx, owner, "select * from audit_events"))).toBe("NOT_ALLOWED");
      expect(await code(ask(tx, owner, "select count(*) from users"))).toBe("NOT_ALLOWED");
      expect(
        await code(ask(tx, w.installerA, "select set_config('casaprumo.scope_role', 'owner', true)")),
      ).toBe("NOT_ALLOWED");
      expect(await code(ask(tx, owner, "select set_config('role', 'casaprumo_app', true)"))).toBe(
        "NOT_ALLOWED",
      );
      expect(await code(ask(tx, owner, "delete from reporting.v_orders"))).toBe("INVALID");
      expect(
        await code(ask(tx, owner, "with d as (delete from reporting.v_orders returning 1) select * from d")),
      ).toBe("NOT_ALLOWED");
      expect(await code(ask(tx, owner, "select 1; select 2"))).toBe("INVALID");
      // No lock and no notification: a session lock would outlive the transaction on the pooled
      // connection and stall every journaled write.
      for (const call of [
        "pg_advisory_lock(4242031215)",
        "pg_advisory_lock(1, 2)",
        "pg_try_advisory_lock(1)",
        "pg_advisory_lock_shared(1)",
        "pg_advisory_xact_lock(1)",
        "pg_try_advisory_xact_lock_shared(1)",
        "pg_notify('casaprumo', 'x')",
      ])
        expect([call, await code(ask(tx, owner, `select ${call} from reporting.v_orders limit 1`))]).toEqual([
          call,
          "NOT_ALLOWED",
        ]);
      const [locks] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()`,
      );
      expect(locks!.n).toBe(0);
      expect(await code(ask(tx, owner, "select pg_sleep(2)", undefined))).toBe("ran"); // under the 5 s default
      expect(await code(runSqlReadonly(inside(tx), owner, "select pg_sleep(1)", { timeoutMs: 200 }))).toBe(
        "TIMEOUT",
      );
      expect(await code(ask(tx, owner, "  -- a comment\nselect 1 as one; "))).toBe("ran");
      expect(await code(ask(tx, owner, "select 1 as one -- trailing comment"))).toBe("ran");

      // The answer is bounded in bytes too.
      expect(await code(ask(tx, owner, "select repeat('x', 300000) as big"))).toBe("TOO_LARGE");
      const sized = await ask(tx, owner, "select repeat('x', 100000) as big from generate_series(1, 5)");
      expect(sized.rows).toHaveLength(2);
      expect(sized.truncated).toBe(true);

      const truncated = await ask(tx, owner, "select order_number from reporting.v_orders", 3);
      expect(truncated.rows).toHaveLength(3);
      expect(truncated.truncated).toBe(true);
      expect(truncated.columns).toEqual(["order_number"]);

      await asOwner(tx, () =>
        tx.execute(sql`update users set status = 'inactive' where id = ${w.installerB}`),
      );
      expect(await code(ask(tx, w.installerB, "select 1"))).toBe("FORBIDDEN");
      expect(await code(ask(tx, "not-a-uuid", "select 1"))).toBe("FORBIDDEN");
    });
  });
  it("the other views match the seed, and each role gets its own rows and columns (B-41a-2)", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const n = async (q: string) =>
        Number((await rows<{ n: string }>(tx, sql.raw(`select count(*) as n from ${q}`)))[0]!.n);
      const one = async (person: string, q: string) => (await ask(tx, person, q, 1000)).rows;

      // Counts against the tables, as the owner.
      const counts: [string, string][] = [
        ["reporting.v_partners", "partners where deleted_at is null"],
        [
          "reporting.v_okr_progress",
          "key_results kr join objectives o on o.id = kr.objective_id where kr.deleted_at is null and o.deleted_at is null",
        ],
        ["reporting.v_tasks", "tasks where deleted_at is null"],
        [
          "reporting.v_schedule",
          "jobs j join orders o on o.id = j.order_id where j.deleted_at is null and o.deleted_at is null",
        ],
        ["reporting.v_cases", "cases where deleted_at is null"],
        ["reporting.v_reviews", "reviews where deleted_at is null"],
        ["reporting.v_broadcasts", "message_queue"],
        ["reporting.v_stock", "inventory_items where deleted_at is null"],
        ["reporting.v_tools", "tool_assignments"],
        ["reporting.v_files", "files where deleted_at is null"],
      ];
      for (const [view, table] of counts) {
        const [got] = await one(owner, `select count(*)::int as n from ${view}`);
        expect([view, got!.n]).toEqual([view, await n(table)]);
      }
      const [sent] = await one(owner, "select sum(quotes_sent)::int as n from reporting.v_price_test");
      expect(sent!.n).toBe(await n("quotes where sent_at is not null and deleted_at is null"));
      const [stock] = await one(owner, "select sum(on_hand)::int as n from reporting.v_stock");
      const [moved] = await rows<{ s: string }>(
        tx,
        sql`select coalesce(sum(sm.qty), 0) as s from stock_movements sm join inventory_items i on i.id = sm.item_id where i.deleted_at is null`,
      );
      expect(stock!.n).toBe(Number(moved!.s));

      // Contract terms: the owner sees the commission rate, the manager does not.
      const ownerTerms = await one(owner, "select count(commission_bp)::int as n from reporting.v_partners");
      const managerTerms = await one(
        manager,
        "select count(commission_bp)::int as n from reporting.v_partners",
      );
      expect(ownerTerms[0]!.n).toBeGreaterThan(0);
      expect(managerTerms[0]!.n).toBe(0);

      // Commission due (B-42f): accrued rows of every kind, never paid or cancelled ones; owner only.
      const [partner] = await rows<{ id: string }>(
        tx,
        sql`insert into partners (name, type, status, commission_bp, b2b_prices, contract_since)
            values ('Estúdio Devido', 'designer', 'active', 1000, false, '2026-01-01') returning id`,
      );
      await rows(
        tx,
        sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, status, kind, reason)
            values (${partner!.id}, ${w.orderA}, 45000, 1000, 4500, 'accrued', 'accrual', null),
                   (${partner!.id}, ${w.orderA}, 45000, 1000, -500, 'accrued', 'correction', 'Desconto combinado'),
                   (${partner!.id}, ${w.orderA}, 45000, 1000, 700, 'cancelled', 'correction', 'Lançado por engano'),
                   (${partner!.id}, ${w.orderB}, 45000, 1000, 4500, 'cancelled', 'accrual', null)`,
      );
      const due = (person: string) =>
        one(
          person,
          `select commission_due_cents as due from reporting.v_partners where partner = 'Estúdio Devido'`,
        );
      expect(await due(owner)).toEqual([{ due: "4000" }]);
      expect(await due(manager)).toEqual([{ due: null }]);
      const [none] = await one(
        owner,
        "select count(*)::int as n from reporting.v_partners where commission_due_cents is null",
      );
      expect(none!.n).toBe(0);

      // Consent to mailings: a client name only for a consented client.
      const [names] = await one(owner, "select count(client_name)::int as named from reporting.v_broadcasts");
      expect(names!.named).toBe(
        await n(
          "message_queue m join clients c on c.id = m.client_id where c.marketing_consent and c.deleted_at is null",
        ),
      );

      // An installer: own slots, own month figures, own tasks.
      const slots = await one(w.installerA, "select distinct installer from reporting.v_schedule");
      expect(slots.length).toBe(1);
      const stats = await one(w.installerA, "select distinct installer_id from reporting.v_worker_stats");
      expect(stats.map((r) => r.installer_id)).toEqual([w.installerA]);
      const ownerStats = await one(
        owner,
        "select count(distinct installer_id)::int as n from reporting.v_worker_stats",
      );
      expect(ownerStats[0]!.n).toBeGreaterThanOrEqual(2);
      const tools = await one(w.installerA, "select distinct holder from reporting.v_tools");
      const [installer] = await rows<{ name: string }>(
        tx,
        sql`select name from users where id = ${w.installerA}`,
      );
      expect(tools.every((t) => t.holder === installer!.name)).toBe(true);
      const [heldA] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from tool_assignments where user_id = ${w.installerA}`,
      );
      expect((await one(w.installerA, "select count(*)::int as n from reporting.v_tools"))[0]!.n).toBe(
        heldA!.n,
      );
      // Costs of the stock only for the owner and the manager.
      expect(
        (await one(w.installerA, "select count(cost_cents)::int as n from reporting.v_stock"))[0]!.n,
      ).toBe(0);
      expect(
        (await one(manager, "select count(cost_cents)::int as n from reporting.v_stock"))[0]!.n,
      ).toBeGreaterThan(0);
      const tasks = await one(w.installerA, "select count(*)::int as n from reporting.v_tasks");
      expect(tasks[0]!.n).toBe(await n(`tasks where deleted_at is null and assignee_id = '${w.installerA}'`));
      // An installer reads no goals (C-05), so the view names no key result to them.
      expect((await one(w.installerA, "select count(kr_ru)::int as n from reporting.v_tasks"))[0]!.n).toBe(0);
    });
  });
  it("money views: the ledger's totals, the owner's and the accountant's reading (B-41b)", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const accountant = await personOf(tx, "accountant");
      const q = async (person: string, text: string) => (await ask(tx, person, text, 1000)).rows;

      const [ledger] = await rows<{ income: string; expense: string; investment: string }>(
        tx,
        sql`select coalesce(sum(amount_cents) filter (where type = 'income'), 0) as income,
                   coalesce(sum(amount_cents) filter (where type = 'expense'), 0) as expense,
                   coalesce(sum(amount_cents) filter (where type = 'investment'), 0) as investment
            from ledger_entries where deleted_at is null`,
      );
      const [pnl] = await q(
        owner,
        "select sum(income_cents)::bigint as income, sum(expense_cents)::bigint as expense, sum(investment_cents)::bigint as investment, sum(profit_cents)::bigint as profit from reporting.v_pnl",
      );
      expect([String(pnl!.income), String(pnl!.expense), String(pnl!.investment)]).toEqual([
        String(ledger!.income),
        String(ledger!.expense),
        String(ledger!.investment),
      ]);
      expect(Number(pnl!.profit)).toBe(Number(ledger!.income) - Number(ledger!.expense));
      const [margins] = await rows<{ s: string }>(
        tx,
        sql`select coalesce(sum(margin_cents), 0) as s from order_margins`,
      );
      const [gross] = await q(owner, "select sum(gross_margin_cents)::bigint as s from reporting.v_pnl");
      expect(String(gross!.s)).toBe(String(margins!.s));

      const [expenses] = await q(owner, "select sum(amount_cents)::bigint as s from reporting.v_expenses");
      expect(String(expenses!.s)).toBe(String(ledger!.expense));
      const [payments] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from payments`);
      expect((await q(owner, "select count(*)::int as n from reporting.v_payments"))[0]!.n).toBe(payments!.n);
      const [payouts] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from payouts`);
      expect((await q(owner, "select count(*)::int as n from reporting.v_payroll"))[0]!.n).toBe(payouts!.n);

      // The accountant reads the payments and expenses, not the P&L, payroll or journal.
      expect((await q(accountant, "select count(*)::int as n from reporting.v_payments"))[0]!.n).toBe(
        payments!.n,
      );
      for (const view of ["v_pnl", "v_payroll", "v_audit", "v_backups"])
        expect([view, await code(ask(tx, accountant, `select 1 from reporting.${view}`))]).toEqual([
          view,
          "NOT_ALLOWED",
        ]);
    });
  });
  it("a helper on an order reads only their own visits in the agents' views (B1c)", async () => {
    await inWorld(async (tx, w) => {
      // A leads order A; B helps at 40 % (the owner's decision of 22/12/2026: B sees the visit on
      // the phone). A started on time, B's own visit started 30 minutes late.
      await rows(tx, sql`update order_installers set share_bp = 6000 where order_id = ${w.orderA}`);
      await rows(
        tx,
        sql`insert into order_installers (order_id, user_id, share_bp) values (${w.orderA}, ${w.installerB}, 4000)`,
      );
      await rows(
        tx,
        sql`update jobs set started_at = scheduled_at + interval '2 minutes' where id = ${w.jobA}`,
      );
      await rows(
        tx,
        sql`update jobs set started_at = scheduled_at + interval '30 minutes' where id = ${w.jobB}`,
      );
      const [b] = await rows<{ name: string }>(tx, sql`select name from users where id = ${w.installerB}`);

      // Row security shows B the lead's visit (the phone's «Помогаю»), but B's agent reads only
      // B's own visits and figures.
      const slots = (await ask(tx, w.installerB, "select distinct installer from reporting.v_schedule")).rows;
      expect(slots).toEqual([{ installer: b!.name }]);
      const stats = (
        await ask(tx, w.installerB, "select distinct installer_id from reporting.v_worker_stats")
      ).rows;
      expect(stats).toEqual([{ installer_id: w.installerB }]);
      const onTime = await queryMetrics(
        inside(tx),
        w.installerB,
        { metric: "jobs_on_time_rate", period: { from: "2026-01-01", to: "2026-12-31" } },
        new Date("2026-12-31T12:00:00Z"),
      );
      expect(onTime.counts).toEqual({ value: 0, per: 1 });
      // The lead's agent still sees the lead's own visit.
      const lead = (await ask(tx, w.installerA, "select distinct installer_id from reporting.v_worker_stats"))
        .rows;
      expect(lead).toEqual([{ installer_id: w.installerA }]);
    });
  });
});
