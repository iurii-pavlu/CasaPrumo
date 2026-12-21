import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/server/audit";
import { metricDefinitions, metricRoles, queryMetrics } from "@/server/reporting/metrics";
import { ReportingError } from "@/server/reporting/run-sql";
import { asOwner, inWorld } from "../installer/world";

// B-41a-3 on a real PostgreSQL: `query_metrics` over the reporting views as the person who asked.

const ROLLBACK = new Error("rolled back on purpose");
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

const one = async <T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) =>
  asOwner(tx, async () => (await tx.execute<T>(query)).rows[0]!);

const personOf = async (tx: DbExecutor, role: string) =>
  (
    await one<{ id: string }>(
      tx,
      sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
    )
  ).id;

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ran";
  } catch (error) {
    if (error instanceof ReportingError) return error.code;
    throw error;
  }
};

// The whole demo year, so every seeded row is inside the period.
const YEAR = { from: "2026-01-01", to: "2026-12-31" };
const NOW = new Date("2026-12-31T12:00:00Z");

describe("query_metrics (B-41a-3)", () => {
  it("counts match the tables, with their counts and n", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const ask = (metric: string, extra: object = {}) =>
        queryMetrics(inside(tx), owner, { metric, period: YEAR, ...extra }, NOW);

      const paid = await one<{ n: number; s: string }>(
        tx,
        sql`select count(*)::int as n, coalesce(sum(final_amount_cents), 0) as s from orders
            where status = 'paid' and deleted_at is null and paid_at >= '2026-01-01T03:00:00Z' and paid_at < '2027-01-01T03:00:00Z'`,
      );
      expect(await ask("orders_paid")).toMatchObject({ value: paid.n, n: paid.n, unit: "count" });
      expect(await ask("revenue")).toMatchObject({ value: Number(paid.s), unit: "cents" });
      expect(await ask("avg_ticket")).toMatchObject({
        value: Math.round(Number(paid.s) / paid.n),
        counts: { value: Number(paid.s), per: paid.n },
        n: paid.n,
        fewData: paid.n < 10,
      });

      const leads = await one<{ n: number; q: number }>(
        tx,
        sql`select count(*)::int as n,
                   count(*) filter (where exists (select 1 from orders o join quotes q on q.order_id = o.id
                     where o.lead_id = l.id and q.sent_at is not null and q.deleted_at is null and o.deleted_at is null))::int as q
            from leads l where l.deleted_at is null`,
      );
      expect(await ask("leads")).toMatchObject({ value: leads.n });
      expect(await ask("lead_to_quote_rate")).toMatchObject({
        value: Math.round((leads.q / leads.n) * 1000) / 10,
        counts: { value: leads.q, per: leads.n },
        unit: "percent",
      });

      const partners = await one<{ n: number }>(
        tx,
        sql`select count(*)::int as n from partners where status = 'active' and deleted_at is null`,
      );
      expect(await ask("active_partners")).toMatchObject({ value: partners.n, period: null });

      const ledger = await one<{ profit: string; margin: string }>(
        tx,
        sql`select
              (select coalesce(sum(case when type = 'income' then amount_cents when type = 'expense' then -amount_cents else 0 end), 0)
                 from ledger_entries where deleted_at is null and date between '2026-01-01' and '2026-12-31') as profit,
              (select coalesce(sum(margin_cents), 0) from order_margins
                 where paid_at >= '2026-01-01T03:00:00Z' and paid_at < '2027-01-01T03:00:00Z') as margin`,
      );
      expect(await ask("net_profit")).toMatchObject({ value: Number(ledger.profit), unit: "cents" });
      expect(await ask("gross_margin")).toMatchObject({ value: Number(ledger.margin), unit: "cents" });

      // Counted by month: a period inside December answers for all of December and says so.
      const december = { from: "2026-12-01", to: "2026-12-31" };
      for (const key of ["net_profit", "gross_margin"]) {
        const part = await ask(key, { period: { from: "2026-12-10", to: "2026-12-15" } });
        expect(part.period).toEqual(december);
        expect(part.value).toBe((await ask(key, { period: december })).value);
        expect((await ask(key, { period: { from: "2026-11-20", to: "2026-12-05" } })).period).toEqual({
          from: "2026-11-01",
          to: "2026-12-31",
        });
      }
      // Other metrics keep the dates asked for.
      expect((await ask("leads", { period: { from: "2026-12-10", to: "2026-12-15" } })).period).toEqual({
        from: "2026-12-10",
        to: "2026-12-15",
      });

      // Grouped by city: the groups add up to the total.
      const byCity = await ask("orders_paid", { groupBy: "city" });
      expect(byCity.groups!.reduce((s, g) => s + (g.value ?? 0), 0)).toBe(paid.n);
      const byMonth = await ask("leads", { groupBy: "month" });
      expect(byMonth.groups!.every((g) => /^2026-\d{2}-01$/.test(g.group))).toBe(true);

      // Every metric runs for the owner.
      for (const def of metricDefinitions)
        expect([def.key, await code(ask(def.key))]).toEqual([def.key, "ran"]);
    });
  });

  it("refuses a metric of another role, an unknown metric, a bad period and a city a metric lacks", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      for (const def of metricDefinitions) {
        const expected = metricRoles(def).includes("installer") ? "ran" : "NOT_ALLOWED";
        expect([
          def.key,
          await code(queryMetrics(inside(tx), w.installerA, { metric: def.key, period: YEAR }, NOW)),
        ]).toEqual([def.key, expected]);
      }
      // The installer's paid orders are their own only.
      const own = await queryMetrics(inside(tx), w.installerA, { metric: "orders_paid", period: YEAR }, NOW);
      const mine = await one<{ n: number }>(
        tx,
        sql`select count(distinct o.id)::int as n from orders o join order_installers oi on oi.order_id = o.id
            where oi.user_id = ${w.installerA} and o.status = 'paid' and o.deleted_at is null`,
      );
      expect(own.value).toBe(mine.n);

      expect(await code(queryMetrics(inside(tx), owner, { metric: "cac" }, NOW))).toBe("INVALID");
      expect(
        await code(queryMetrics(inside(tx), owner, { metric: "net_profit", groupBy: "week" }, NOW)),
      ).toBe("INVALID");
      expect(
        await code(
          queryMetrics(
            inside(tx),
            owner,
            { metric: "leads", period: { from: "2026-12-31", to: "2026-01-01" } },
            NOW,
          ),
        ),
      ).toBe("INVALID");
      expect(
        await code(
          queryMetrics(
            inside(tx),
            owner,
            { metric: "task_completion_rate", filters: { city: "blumenau" } },
            NOW,
          ),
        ),
      ).toBe("INVALID");
      expect(
        await code(queryMetrics(inside(tx), owner, { metric: "open_cases", groupBy: "month" }, NOW)),
      ).toBe("INVALID");
      expect(
        await code(queryMetrics(inside(tx), owner, { metric: "leads", filters: { city: "x'; drop" } }, NOW)),
      ).toBe("INVALID");
    });
  });
});
