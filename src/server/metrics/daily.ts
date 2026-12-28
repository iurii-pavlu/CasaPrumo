/**
 * What each metric was on each São Paulo day (C-13, docs/BACKEND.md §20.1):
 * the calculation behind `metric_values`.
 *
 * It has no formula of its own. Every figure comes from what the Metrics
 * screen reads live: the funnel from `loadFunnelDays` (the OMTM card counts
 * with it), money and orders paid from `v_channel_performance` (the channels
 * and the CAC), the margin from `loadMarginDays` (unit economics), and the
 * metrics without a card yet from their definition in `query_metrics`. So a
 * stored value and the live number cannot come from two calculations.
 *
 * A figure is kept as its exact numerator and denominator per day, city and
 * channel, so any period, city or channel is a sum of rows. Null city or
 * channel: the row belongs to no one city or channel.
 */
import { and, count, gte, inArray, lt, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { metricRegistry, type MetricKey } from "@/features/metrics/definitions";
import type { DbExecutor } from "@/server/audit/types";
import { metricOf, partPerDay, roundFigure } from "@/server/reporting/metrics";
import { loadMarginDays, type DayRange, type LeadSource } from "./channels";

type FunnelStage = (typeof schema.funnelStage.enumValues)[number];

/** One figure of one day, city and channel, as `metric_values` holds it. */
export interface DayFigure {
  metric: MetricKey;
  day: string;
  cityId: string | null;
  channel: LeadSource | null;
  /** Null: not known (no ad spend was entered), which is not zero. */
  numerator: number | null;
  /** Null for a plain count or sum. */
  denominator: number | null;
  /** The cases behind it (§20.1). */
  n: number;
}

/** Funnel steps of one day, city and channel. */
export interface FunnelDay {
  day: string;
  cityId: string | null;
  channel: LeadSource | null;
  stage: FunnelStage;
  n: number;
}

/** The funnel steps of the period per São Paulo day, city and channel, up to `now`. */
export async function loadFunnelDays(
  db: DbExecutor,
  { from, to }: DayRange,
  now: Date,
  stages: readonly FunnelStage[],
): Promise<FunnelDay[]> {
  const e = schema.metricEvents;
  const day = sql<string>`to_char(${e.ts} at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')`;
  const end = new Date(Date.parse(`${to}T00:00:00-03:00`) + 86_400_000);
  return db
    .select({ day, cityId: e.cityId, channel: e.channel, stage: e.stage, n: count() })
    .from(e)
    .where(
      and(
        inArray(e.stage, [...stages]),
        gte(e.ts, new Date(`${from}T00:00:00-03:00`)),
        lt(e.ts, end < now ? end : now),
      ),
    )
    .groupBy(day, e.cityId, e.channel, e.stage);
}

/** The metrics counted from the funnel's steps: one step, or its share of another. */
const funnelMetrics = {
  dialogs_started: ["dialog_started"],
  leads: ["lead_qualified"],
  dialog_to_lead_rate: ["lead_qualified", "dialog_started"],
  quotes_sent: ["quote_sent"],
  lead_to_quote_rate: ["quote_sent", "lead_qualified"],
  quotes_agreed: ["quote_accepted"],
  lead_to_agreed_quote: ["quote_accepted", "lead_qualified"],
  agreed_to_paid_rate: ["paid", "quote_accepted"],
  reviews_5star: ["review_5star"],
  review_rate: ["review_5star", "paid"],
} as const satisfies Partial<Record<MetricKey, readonly [FunnelStage] | readonly [FunnelStage, FunnelStage]>>;

/** Counted from `v_channel_performance`: orders paid now and ad spend. */
const channelMetrics = ["orders_paid", "revenue", "avg_ticket", "ad_spend", "cac", "roas"] as const;
/** Counted from the margin snapshots; the owner's alone, as their definitions (§4.5). */
const marginMetrics = ["order_margin", "order_margin_rate"] as const;
/** No card of their own yet: counted by their definition in `query_metrics`. */
const queryMetricsByDay = ["jobs_on_time_rate", "rework_rate"] as const;
/** What is true now: a past day cannot be counted again, so only today's row is ever written. */
export const metricsOfNow = ["open_cases", "active_partners"] as const;

/** Metrics whose past days are counted again whenever their data changed. */
export const metricsByDay: readonly MetricKey[] = [
  ...(Object.keys(funnelMetrics) as (keyof typeof funnelMetrics)[]),
  ...channelMetrics,
  ...marginMetrics,
  ...queryMetricsByDay,
];

const unitOf = new Map(metricRegistry.map((m) => [m.key, m.unit]));

/** The row's own figure in the metric's unit, rounded as `query_metrics` answers. */
export function figureOf({
  metric,
  numerator,
  denominator,
}: Pick<DayFigure, "metric" | "numerator" | "denominator">): number | null {
  if (numerator === null || denominator === 0) return null;
  // Spend entered as zero gives no CAC, as on the screen: a customer never cost R$ 0.
  if (metric === "cac" && numerator === 0) return null;
  return roundFigure(unitOf.get(metric)!, denominator === null ? numerator : numerator / denominator);
}

/** Adds up numerators, denominators and cases per metric, day, city and channel. */
class Figures {
  private readonly rows = new Map<string, DayFigure>();

  add(
    metric: MetricKey,
    at: { day: string; cityId?: string | null; channel?: LeadSource | null },
    {
      numerator = null,
      denominator = null,
      n = 0,
    }: Partial<Pick<DayFigure, "numerator" | "denominator" | "n">>,
  ): void {
    const { day, cityId = null, channel = null } = at;
    const key = `${metric}|${day}|${cityId ?? ""}|${channel ?? ""}`;
    const row = this.rows.get(key);
    if (!row) this.rows.set(key, { metric, day, cityId, channel, numerator, denominator, n });
    else {
      if (numerator !== null) row.numerator = (row.numerator ?? 0) + numerator;
      if (denominator !== null) row.denominator = (row.denominator ?? 0) + denominator;
      row.n += n;
    }
  }

  list(): DayFigure[] {
    return [...this.rows.values()];
  }
}

/** Every day of the range, both ends included. */
export function daysOf({ from, to }: DayRange): string[] {
  const days: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000)
    days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

/** Metrics whose figure is unknown, not zero, while no ad spend was entered. */
const unknownWithoutSpend: ReadonlySet<MetricKey> = new Set(["ad_spend", "cac"]);
/** A plain count or sum has no denominator. */
const plain: ReadonlySet<MetricKey> = new Set([
  "dialogs_started",
  "leads",
  "quotes_sent",
  "quotes_agreed",
  "reviews_5star",
  "orders_paid",
  "revenue",
  "ad_spend",
  ...metricsOfNow,
]);

/** A zero row for each metric and day without one: the day was counted and nothing happened. */
function withZeroDays(
  figures: readonly DayFigure[],
  metrics: readonly MetricKey[],
  days: readonly string[],
): DayFigure[] {
  const counted = new Set(figures.map((f) => `${f.metric}|${f.day}`));
  const zeros = metrics.flatMap((metric) =>
    days
      .filter((day) => !counted.has(`${metric}|${day}`))
      .map((day): DayFigure => ({
        metric,
        day,
        cityId: null,
        channel: null,
        numerator: unknownWithoutSpend.has(metric) ? null : 0,
        denominator: plain.has(metric) ? null : 0,
        n: 0,
      })),
  );
  return [...figures, ...zeros];
}

async function cityIds(db: DbExecutor): Promise<Map<string, string>> {
  const rows = await db.select({ id: schema.cities.id, slug: schema.cities.slug }).from(schema.cities);
  return new Map(rows.map((c) => [c.slug, c.id]));
}

/**
 * The figures of `metricsByDay` for each day of the range. Reads as the
 * transaction's row scope, so call it inside `withRowScope(systemScope)`.
 */
export async function dayFigures(db: DbExecutor, range: DayRange, now: Date): Promise<DayFigure[]> {
  const figures = new Figures();
  const cities = await cityIds(db);
  const cityOf = (slug: string | null) => (slug === null ? null : (cities.get(slug) ?? null));

  const steps = await loadFunnelDays(db, range, now, [
    "dialog_started",
    "lead_qualified",
    "quote_sent",
    "quote_accepted",
    "paid",
    "review_5star",
  ]);
  for (const [metric, [of, per]] of Object.entries(funnelMetrics) as [
    keyof typeof funnelMetrics,
    readonly [FunnelStage, FunnelStage?],
  ][])
    for (const s of steps) {
      if (!per) {
        if (s.stage === of) figures.add(metric, s, { numerator: s.n, n: s.n });
      } else if (s.stage === of) figures.add(metric, s, { numerator: s.n, denominator: 0 });
      else if (s.stage === per) figures.add(metric, s, { numerator: 0, denominator: s.n, n: s.n });
    }

  const { rows: channels } = await db.execute<{
    day: string;
    channel: LeadSource | null;
    city: string | null;
    spend: string | null;
    entries: number;
    paid: number;
    revenue: string;
  }>(sql`
    select day::text as day, channel, city, sum(spend_cents) as spend, count(spend_cents)::int as entries,
           sum(paid)::int as paid, sum(revenue_cents) as revenue
    from reporting.v_channel_performance
    where day between ${range.from}::date and ${range.to}::date
    group by day, channel, city`);
  for (const c of channels) {
    const at = { day: c.day, cityId: cityOf(c.city), channel: c.channel };
    // By channel, not by city: the spend of a campaign shown in every city belongs to none, so a
    // city's CAC would come out too low (as `query_metrics`).
    const channel = { day: c.day, channel: c.channel };
    const revenue = Number(c.revenue);
    if (c.paid > 0) {
      figures.add("orders_paid", at, { numerator: c.paid, n: c.paid });
      figures.add("revenue", at, { numerator: revenue, n: c.paid });
      figures.add("avg_ticket", at, { numerator: revenue, denominator: c.paid, n: c.paid });
    }
    const spend = c.spend === null ? null : Number(c.spend);
    if (spend !== null) figures.add("ad_spend", channel, { numerator: spend, n: c.entries });
    if (spend !== null || c.paid > 0) {
      figures.add("cac", channel, { numerator: spend, denominator: c.paid, n: c.paid });
      figures.add("roas", channel, { numerator: revenue, denominator: spend ?? 0, n: c.paid });
    }
  }

  for (const m of await loadMarginDays(db, range)) {
    figures.add("order_margin", m, { numerator: m.marginCents, denominator: m.orders, n: m.orders });
    figures.add("order_margin_rate", m, {
      numerator: m.marginCents,
      denominator: m.revenueCents,
      n: m.orders,
    });
  }

  for (const metric of queryMetricsByDay) {
    const { value, per } = metricOf(metric);
    for (const r of await partPerDay(db, value, range))
      figures.add(metric, { day: r.day, cityId: cityOf(r.city) }, { numerator: r.v, denominator: 0 });
    if (per)
      for (const r of await partPerDay(db, per, range))
        figures.add(
          metric,
          { day: r.day, cityId: cityOf(r.city) },
          { numerator: 0, denominator: r.v, n: r.v },
        );
  }

  return withZeroDays(figures.list(), metricsByDay, daysOf(range));
}

/** The figures of `metricsOfNow`, written on `today`. */
export async function nowFigures(db: DbExecutor, today: string): Promise<DayFigure[]> {
  const figures = new Figures();
  const cities = await cityIds(db);
  for (const metric of metricsOfNow)
    for (const r of await partPerDay(db, metricOf(metric).value, { from: today, to: today }))
      figures.add(
        metric,
        { day: r.day, cityId: r.city === null ? null : (cities.get(r.city) ?? null) },
        { numerator: r.v, n: r.v },
      );
  return withZeroDays(figures.list(), metricsOfNow, [today]);
}
