import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { MetricKey } from "@/features/metrics/definitions";
import { cacCents, pct } from "@/features/metrics/logic";
import { rowScopeOf, setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit";
import { metricsRefresh, metricsSnapshot } from "@/server/jobs/metric-values";
import { daysOf, figureOf } from "@/server/metrics/daily";
import { refreshMetricValues, snapshotMetricValues } from "@/server/metrics/values";
import { queryMetrics } from "@/server/reporting/metrics";
import { channelOfSource, loadMetricsData } from "@/server/repositories/db/metrics";
import { asOwner, inWorld } from "../installer/world";
import { inside, NOW, personOf, rows, WEEK, week, weekMargins } from "./week";

// C-13 on a real PostgreSQL, as the app role with row-level security: the stored values of the week of
// `week.ts` and of the demo's own weeks must be what Metrics and `query_metrics` show live.

/** 02:45 of 17/03/2027 in São Paulo: the nightly run after the week. */
const NIGHT = new Date("2027-03-17T05:45:00Z");
const DEMO = { from: "2026-11-01", to: "2026-12-31" };

interface Sum {
  value: number;
  per: number | null;
  n: number;
}
type Range = { from: string; to: string };
const groupings = {
  all: sql`''`,
  day: sql`v.date::text`,
  city: sql`coalesce(c.slug, '')`,
  channel: sql`coalesce(v.channel::text, '')`,
};

/** The stored rows of a metric added up, as every reader of them must do. */
async function stored(tx: DbExecutor, metric: MetricKey, { from, to }: Range, by: keyof typeof groupings) {
  const found = await rows<{ g: string; value: number; per: number | null; n: number }>(
    tx,
    sql`select ${groupings[by]} as g, coalesce(sum(v.numerator), 0)::float8 as value,
               sum(v.denominator)::float8 as per, sum(v.n)::int as n
        from metric_values v left join cities c on c.id = v.city_id
        where v.metric_key = ${metric} and v.date between ${from}::date and ${to}::date group by 1`,
  );
  return new Map(found.map(({ g, ...rest }): [string, Sum] => [g, rest]));
}
/** Without the groups where nothing happened: a stored zero day is no group of a live answer. */
const happened = (groups: Map<string, Sum>) =>
  Object.fromEntries([...groups].filter(([, s]) => s.value !== 0 || (s.per ?? 0) !== 0).sort());

const count = async (tx: DbExecutor, where: ReturnType<typeof sql>) =>
  (await rows<{ n: number }>(tx, sql`select count(*)::int as n from metric_values where ${where}`))[0]!.n;

/** The metrics `query_metrics` answers too, and how it can be split. */
const asked: [MetricKey, ("day" | "city" | "channel")[]][] = [
  ["orders_paid", ["day", "city"]],
  ["revenue", ["day", "city"]],
  ["avg_ticket", ["day", "city"]],
  ["jobs_on_time_rate", ["day", "city"]],
  ["rework_rate", ["day", "city"]],
  ["ad_spend", ["day", "channel"]],
  ["cac", ["day", "channel"]],
  ["roas", ["day", "channel"]],
];

async function expectAsQueryMetrics(tx: DbExecutor, ranges: readonly Range[]) {
  const owner = await personOf(tx, "owner");
  for (const period of ranges)
    for (const [metric, splits] of asked)
      for (const groupBy of splits) {
        const label = `${metric} by ${groupBy} from ${period.from}`;
        const answer = await queryMetrics(inside(tx), owner, { metric, period, groupBy }, NOW);
        const total = (await stored(tx, metric, period, "all")).get("")!;
        expect([total.value, total.per], label).toEqual([answer.counts.value, answer.counts.per ?? null]);
        expect(total.n, label).toBe(answer.n);
        const live = new Map(
          answer.groups!.map((g): [string, Sum] => [
            g.group,
            { value: g.counts.value, per: g.counts.per ?? null, n: g.n },
          ]),
        );
        const strip = (groups: Record<string, Sum>) =>
          Object.fromEntries(Object.entries(groups).map(([g, s]) => [g, [s.value, s.per]]));
        expect(strip(happened(await stored(tx, metric, period, groupBy))), label).toEqual(
          strip(happened(live)),
        );
      }
}

describe("metric_values (C-13)", () => {
  it("holds what query_metrics and the Metrics screen show, per day, city and channel", async () => {
    await inWorld(async (tx) => {
      await weekMargins(tx, await week(tx));
      await snapshotMetricValues(tx, NIGHT);
      await expectAsQueryMetrics(tx, [WEEK, DEMO]);

      // By hand (week.ts): R$ 200,01 of spend ÷ 5 orders; the order paid on 12/03 at 23:30 in São
      // Paulo is 13/03 in UTC and stays on 12/03.
      expect((await stored(tx, "cac", WEEK, "all")).get("")).toEqual({ value: 20_001, per: 5, n: 5 });
      expect(
        [...(await stored(tx, "orders_paid", WEEK, "day"))].sort().map(([day, s]) => [day.slice(8), s.value]),
      ).toEqual([
        ["10", 0],
        ["11", 0],
        ["12", 1],
        ["13", 1],
        ["14", 1],
        ["15", 1],
        ["16", 1],
      ]);

      // The screen of 16/03, when the week had just ended.
      const personId = await personOf(tx, "owner");
      const screen = await withRowScope(tx, rowScopeOf({ role: "owner", personId }), (sp) =>
        loadMetricsData(sp, NOW, { margin: true }),
      );
      const agreed = await stored(tx, "lead_to_agreed_quote", WEEK, "channel");
      const cac = await stored(tx, "cac", WEEK, "channel");
      const revenue = await stored(tx, "revenue", WEEK, "channel");
      const dialogs = await stored(tx, "dialogs_started", WEEK, "channel");
      const ofChannel = (groups: Map<string, Sum>, channel: string, key: "value" | "per") =>
        [...groups]
          .filter(
            ([source]) =>
              (source ? channelOfSource[source as keyof typeof channelOfSource] : "other") === channel,
          )
          .reduce((total, [, s]) => total + (s[key] ?? 0), 0);
      for (const c of screen.channels)
        expect(
          {
            spend: ofChannel(cac, c.channel, "value"),
            dialogs: ofChannel(dialogs, c.channel, "value"),
            leads: ofChannel(agreed, c.channel, "per"),
            agreed: ofChannel(agreed, c.channel, "value"),
            paid: ofChannel(cac, c.channel, "per"),
            revenue: ofChannel(revenue, c.channel, "value"),
          },
          c.channel,
        ).toEqual({
          spend: c.spendCents ?? 0,
          dialogs: c.dialogs,
          leads: c.leads,
          agreed: c.agreed,
          paid: c.paid,
          revenue: c.revenueCents,
        });

      // The CAC itself, where zero and not known differ: Maps entered R$ 0 and shows R$ 0, a referral
      // has no spend entered and shows «—», on the screen, in query_metrics and from the stored rows.
      const spent = await rows<{ source: string; numerator: number | null; per: number }>(
        tx,
        sql`select coalesce(channel::text, '') as source, sum(numerator)::float8 as numerator,
                   sum(denominator)::float8 as per
            from metric_values where metric_key = 'cac' and date between ${WEEK.from}::date and ${WEEK.to}::date
            group by channel`,
      );
      const storedCac = Object.fromEntries(
        spent.map((s) => [s.source, figureOf({ metric: "cac", numerator: s.numerator, denominator: s.per })]),
      );
      expect(storedCac).toMatchObject({ ig_ads: 5_000, google_maps: 0, referral: null, google_ads: null });
      const live = await queryMetrics(
        inside(tx),
        personId,
        { metric: "cac", period: WEEK, groupBy: "channel" },
        NOW,
      );
      for (const g of live.groups!) expect(storedCac[g.group], g.group).toBe(g.value);
      const shown = Object.fromEntries(screen.channels.map((c) => [c.channel, cacCents(c)]));
      for (const [source, channel] of [
        ["ig_ads", "metaWhatsapp"],
        ["google_ads", "googleAds"],
        ["google_maps", "googleMaps"],
        ["referral", "referrals"],
      ] as const)
        expect(storedCac[source], source).toBe(shown[channel]);

      expect((await stored(tx, "lead_to_agreed_quote", WEEK, "all")).get("")).toMatchObject({
        value: screen.omtm.agreed,
        per: screen.omtm.leads,
      });
      // Every point of the trend is the stored 7 days that end on it.
      const byDay = await stored(tx, "lead_to_agreed_quote", { from: "2027-02-01", to: WEEK.to }, "day");
      for (const point of screen.omtmTrend) {
        const end = Date.parse(point.date);
        const seven = [...byDay].filter(
          ([day]) => Date.parse(day) <= end && Date.parse(day) > end - 7 * 86_400_000,
        );
        const sumOf = (key: "value" | "per") => seven.reduce((total, [, s]) => total + (s[key] ?? 0), 0);
        expect(pct(sumOf("value"), sumOf("per")), point.date).toBe(point.percent);
      }

      const margin = screen.unitEconomics.margin;
      if (margin === null || margin === "hidden") throw new Error("the owner has a margin");
      const marginWeek = (await stored(tx, "order_margin", WEEK, "all")).get("")!;
      expect(marginWeek).toEqual({ value: 37_875, per: 2, n: 2 });
      expect(Math.round(marginWeek.value / marginWeek.per!)).toBe(margin.marginCents);
      expect((await stored(tx, "order_margin_rate", WEEK, "all")).get("")).toEqual({
        value: 37_875,
        per: 75_000,
        n: 2,
      });
    });
  });

  it("every 15 minutes writes today and yesterday, and a repeated run writes nothing", async () => {
    await inWorld(async (tx) => {
      await week(tx);
      const first = await refreshMetricValues(tx, NOW);
      expect(first.written).toBeGreaterThan(0);
      expect(first.removed).toBe(0);
      const days = await rows<{ day: string }>(
        tx,
        sql`select distinct date::text as day from metric_values order by 1`,
      );
      expect(days.map((d) => d.day)).toEqual(["2027-03-15", "2027-03-16"]);
      expect((await stored(tx, "orders_paid", WEEK, "all")).get("")).toEqual({ value: 2, per: null, n: 2 });
      expect(await refreshMetricValues(tx, NOW)).toEqual({ written: 0, removed: 0 });

      expect((await snapshotMetricValues(tx, NIGHT)).written).toBeGreaterThan(0);
      expect(await snapshotMetricValues(tx, NIGHT)).toEqual({ written: 0, removed: 0 });
      // Both jobs touch 16/03 and agree on it.
      expect(await refreshMetricValues(tx, NOW)).toEqual({ written: 0, removed: 0 });

      // As the worker runs them, at the real time.
      const context = { db: tx, data: {}, attempt: 1, signal: new AbortController().signal } as never;
      await metricsRefresh.run(context);
      await metricsSnapshot.run(context);
    });
  });

  it("the nightly run takes a late refund, correction and ad spend into a day of any age", async () => {
    await inWorld(async (tx) => {
      const { first } = await week(tx);
      await snapshotMetricValues(tx, NIGHT);
      const old = (
        await rows<{ id: string; day: string; cents: number }>(
          tx,
          sql`select id, (paid_at at time zone 'America/Sao_Paulo')::date::text as day, final_amount_cents::int as cents
              from orders where status = 'paid' and paid_at < '2026-12-31' and deleted_at is null order by paid_at limit 1`,
        )
      )[0]!;
      const oldDay = { from: old.day, to: old.day };
      const before = (await stored(tx, "revenue", oldDay, "all")).get("")!;
      const day12 = { from: "2027-03-12", to: "2027-03-12" };
      expect((await stored(tx, "cac", day12, "all")).get("")).toEqual({ value: 5_000, per: 1, n: 1 });

      // The payment of 12/03 is given back; the price of an order paid three months ago is corrected;
      // the spend of a day before the week is corrected.
      await rows(tx, sql`update orders set status = 'awaiting_payment', paid_at = null where id = ${first}`);
      await rows(
        tx,
        sql`update orders set final_amount_cents = final_amount_cents - 1000 where id = ${old.id}`,
      );
      await rows(tx, sql`update ad_spend_daily set spend_cents = 50000 where date = '2027-03-09'`);

      // The 15-minute run leaves past days to the night.
      await refreshMetricValues(tx, NIGHT);
      expect((await stored(tx, "revenue", oldDay, "all")).get("")).toEqual(before);

      const change = await snapshotMetricValues(tx, NIGHT);
      expect(change.written).toBeGreaterThan(0);
      // Only the three days that changed are written.
      expect(change.written).toBeLessThan(25);
      expect((await stored(tx, "revenue", oldDay, "all")).get("")).toEqual({
        ...before,
        value: before.value - 1000,
      });
      expect((await stored(tx, "cac", day12, "all")).get("")).toEqual({ value: 5_000, per: 0, n: 0 });
      // The order's row is gone and the day keeps a zero one.
      expect(await count(tx, sql`metric_key = 'orders_paid' and date = '2027-03-12'`)).toBe(1);
      expect((await stored(tx, "orders_paid", day12, "all")).get("")).toEqual({ value: 0, per: null, n: 0 });
      expect(
        (await stored(tx, "ad_spend", { from: "2027-03-09", to: "2027-03-09" }, "all")).get(""),
      ).toMatchObject({ value: 50_000 });
      await expectAsQueryMetrics(tx, [WEEK, DEMO]);

      // A date typed wrong gives days since then, and correcting it takes them away.
      await rows(tx, sql`update ad_spend_daily set date = '2026-09-10' where date = '2027-03-09'`);
      await snapshotMetricValues(tx, NIGHT);
      expect(await count(tx, sql`date = '2026-09-10'`)).toBeGreaterThan(0);
      await rows(tx, sql`update ad_spend_daily set date = '2027-03-09' where date = '2026-09-10'`);
      await snapshotMetricValues(tx, NIGHT);
      expect(await count(tx, sql`date < '2026-11-01'`)).toBe(0);
    });
  });

  it("keeps the number of cases, and tells zero from not known and from not counted", async () => {
    await inWorld(async (tx) => {
      await week(tx);
      // Maps: R$ 0 entered for the day its order was paid.
      await rows(
        tx,
        sql`insert into ad_spend_daily (campaign_id, date, spend_cents, source)
            select id, '2027-03-15', 0, 'manual' from campaigns where code = 'TSD01'`,
      );
      await snapshotMetricValues(tx, NIGHT);
      const read = (metric: MetricKey, day: string) =>
        rows<{ channel: string | null; numerator: string | null; value: string | null; n: number }>(
          tx,
          sql`select channel::text as channel, numerator, value, n from metric_values
              where metric_key = ${metric} and date = ${day}::date order by channel nulls last`,
        );
      // One order paid: the figure is there with its one case, below min_n (10).
      const paidOn = (await read("avg_ticket", "2027-03-12"))[0]!;
      expect([Number(paidOn.value), paidOn.n]).toEqual([45_000, 1]);
      const few = await rows<{ few: boolean }>(
        tx,
        sql`select v.n < d.min_n as few from metric_values v join metric_definitions d on d.key = v.metric_key
            where v.metric_key = 'avg_ticket' and v.date = '2027-03-12'`,
      );
      expect(few).toEqual([{ few: true }]);

      // 14/03: no lead (zero), no spend entered (not known).
      expect(await read("leads", "2027-03-14")).toEqual([
        { channel: null, numerator: "0", value: "0.00", n: 0 },
      ]);
      expect(await read("ad_spend", "2027-03-14")).toEqual([
        { channel: null, numerator: null, value: null, n: 0 },
      ]);
      // 10/03: spend entered as zero is a zero; with no order paid that day there is no CAC.
      const maps = (await read("ad_spend", "2027-03-10")).find((r) => r.channel === "google_maps");
      expect(maps).toMatchObject({ numerator: "0", value: "0.00", n: 1 });
      const mapsCac = (await read("cac", "2027-03-10")).find((r) => r.channel === "google_maps");
      expect(mapsCac).toMatchObject({ numerator: "0", value: null });
      // An order paid on a day with R$ 0 entered cost R$ 0; with none entered it is not known.
      expect(await read("cac", "2027-03-15")).toEqual([
        { channel: "google_maps", numerator: "0", value: "0.00", n: 1 },
      ]);
      expect(await read("cac", "2027-03-13")).toEqual([
        { channel: "referral", numerator: null, value: null, n: 1 },
      ]);
      // Every past day since the first one has every metric; a day before it was not counted.
      const perDay = await rows<{ metrics: number; days: number }>(
        tx,
        sql`select count(distinct metric_key)::int as metrics, count(distinct date)::int as days
            from metric_values where date between ${WEEK.from}::date and ${WEEK.to}::date`,
      );
      expect(perDay).toEqual([{ metrics: 20, days: daysOf(WEEK).length }]);
      expect(await count(tx, sql`date = '2026-10-01'`)).toBe(0);
    });
  });

  it("open cases of a past day stay as its last refresh left them", async () => {
    await inWorld(async (tx) => {
      await rows(
        tx,
        sql`insert into cases (order_id, type, sla_due_at, description)
            select id, 'complaint', now() + interval '1 day', 'Teste C-13' from orders order by number limit 1`,
      );
      await refreshMetricValues(tx, NOW);
      const day = (d: string) => ({ from: d, to: d });
      const open = (await stored(tx, "open_cases", day("2027-03-16"), "all")).get("")!.value;
      expect(open).toBeGreaterThan(0);

      await rows(tx, sql`update cases set deleted_at = now()`);
      await refreshMetricValues(tx, NIGHT);
      await snapshotMetricValues(tx, NIGHT);
      expect((await stored(tx, "open_cases", day("2027-03-16"), "all")).get("")!.value).toBe(open);
      expect((await stored(tx, "open_cases", day("2027-03-17"), "all")).get("")!.value).toBe(0);
    });
  });

  it("the owner reads all, a manager all but the margin, anyone else none; only the jobs write", async () => {
    await inWorld(async (tx, w) => {
      await weekMargins(tx, await week(tx));
      await snapshotMetricValues(tx, NIGHT);
      const people = {
        owner: await personOf(tx, "owner"),
        manager: await personOf(tx, "manager"),
        // The policy asks for the role; any user id names the person.
        installer: w.installerA,
        contractor: w.installerA,
        accountant: w.installerA,
      } as const;
      const keys = (role: keyof typeof people) =>
        withRowScope(tx, rowScopeOf({ role, personId: people[role] }), async (sp) => {
          const { rows: found } = await sp.execute<{ key: string }>(
            sql`select distinct metric_key as key from metric_values order by 1`,
          );
          return found.map((r) => r.key);
        });
      const owner = await keys("owner");
      expect(owner).toContain("order_margin");
      expect(await keys("manager")).toEqual(owner.filter((key) => !key.startsWith("order_margin")));
      for (const role of ["installer", "contractor", "accountant"] as const)
        expect(await keys(role), role).toEqual([]);

      const as = (scope: Parameters<typeof setRowScope>[1], change: ReturnType<typeof sql>) =>
        tx.transaction(async (sp) => {
          await setRowScope(sp, scope);
          return (await sp.execute(change)).rowCount;
        });
      const insert = sql`insert into metric_values (metric_key, date, numerator, n) values ('leads', '2027-04-01', 9, 9)`;
      for (const role of ["owner", "manager", "contractor"] as const) {
        const scope = rowScopeOf({ role, personId: people[role] });
        await expect(as(scope, insert), role).rejects.toMatchObject({ cause: { code: "42501" } });
        expect(await as(scope, sql`update metric_values set n = 99`), role).toBe(0);
        expect(await as(scope, sql`delete from metric_values`), role).toBe(0);
      }
      expect(await as(systemScope, insert)).toBe(1);
      // One row per metric, day, city and channel, also where the city and channel are empty.
      await expect(as(systemScope, insert)).rejects.toMatchObject({ cause: { code: "23505" } });
      expect(await asOwner(tx, async () => count(tx, sql`date = '2027-04-01'`))).toBe(1);
    });
  });
});
