/**
 * `query_metrics(metric, period, filters, group_by)` for the agents
 * (docs/BACKEND.md §11.1, §20.1; B-41a-3): named business metrics counted
 * over the reporting views, as the person who asked (`asAgent`: their row
 * scope and agent role, read-only, timeout). A metric reads only views, so a
 * metric the requester's role may not see is refused like its views.
 *
 * Every answer carries the counts behind it and `n`; a rate on fewer than
 * `MIN_N` cases is marked `fewData` (honest small numbers, §20.1).
 *
 * The SQL is built only from the fixed definitions below; the period, the city
 * and the grouping come in as bound parameters or from closed lists.
 */
import { sql, type SQL } from "drizzle-orm";
import type { Role } from "@/demo/types";
import type { DbExecutor } from "@/server/audit/types";
import { REPORTING_SCHEMA, reportingViews } from "./registry";
import { asAgent, ReportingError, type AgentDb } from "./run-sql";

/** Below this many cases in the denominator a rate is marked `fewData` (BACKEND §20.1 `min_n`). */
export const MIN_N = 10;

export type MetricUnit = "count" | "cents" | "percent" | "ratio";
const GROUPS = ["city", "day", "week", "month", "channel", "campaign"] as const;
export type MetricGroupBy = (typeof GROUPS)[number];

/** One aggregate over one view: COUNT(*) or SUM(column) of the rows that match. */
interface Part {
  view: string;
  /** `count` counts the rows; `sum` adds up `column`. */
  agg: "count" | "sum";
  column?: string;
  /** Extra condition on the view's rows (fixed SQL). */
  where?: string;
  /** Period column; null for a snapshot (now). A `month` column holds the first day of its month. */
  period: { column: string; type: "instant" | "date" | "month" } | null;
  /** The view has a `city` column (slug). */
  city: boolean;
  /** The view has the columns `channel` (lead source) and `campaign_code`. */
  channel?: boolean;
}

export interface MetricDefinition {
  key: string;
  description: string;
  unit: MetricUnit;
  /** The value, or the numerator of a ratio. */
  value: Part;
  /** The denominator: a percent (`percent`), an average (`cents`) or a multiple (`ratio`). */
  per?: Part;
  /** The cases behind the number (`n`) when the denominator is money, not cases. */
  cases?: Part;
  /** No row in the numerator means it is not known: the ratio is null, not 0. */
  unknownWithoutRows?: boolean;
}

const paid = "status = 'paid'";
const paidAt = { column: "paid_at", type: "instant" } as const;

/**
 * A column of `v_channel_performance` added up (C-07). By channel or campaign, not by city: the
 * spend of a campaign shown in every city belongs to none, so a city's CAC would come out too low.
 */
const channelSum = (column: "spend_cents" | "paid" | "revenue_cents"): Part => ({
  view: "v_channel_performance",
  agg: "sum",
  column,
  // A day entered as R$ 0 is known spend; a row with none entered is not.
  where: column === "spend_cents" ? "spend_cents is not null" : `${column} > 0`,
  period: { column: "day", type: "date" },
  city: false,
  channel: true,
});

/** A column of `v_web_traffic_daily` added up (C-24); the site is counted whole, not by city. */
const trafficSum = (column: "sessions" | "whatsapp_clicks"): Part => ({
  view: "v_web_traffic_daily",
  agg: "sum",
  column,
  where: `${column} is not null`,
  period: { column: "day", type: "date" },
  city: false,
});

export const metricDefinitions: readonly MetricDefinition[] = [
  {
    key: "leads",
    description: "Leads by their first message",
    unit: "count",
    value: {
      view: "v_leads",
      agg: "count",
      period: { column: "first_message_at", type: "instant" },
      city: true,
    },
  },
  {
    key: "quotes_sent",
    description: "Quotes sent to clients",
    unit: "count",
    value: {
      view: "v_quotes",
      agg: "count",
      where: "sent_at is not null",
      period: { column: "sent_at", type: "instant" },
      city: true,
    },
  },
  {
    key: "lead_to_quote_rate",
    description: "Share of the period's leads that got a quote",
    unit: "percent",
    value: {
      view: "v_leads",
      agg: "count",
      where: "first_quote_sent_at is not null",
      period: { column: "first_message_at", type: "instant" },
      city: true,
    },
    per: {
      view: "v_leads",
      agg: "count",
      period: { column: "first_message_at", type: "instant" },
      city: true,
    },
  },
  {
    key: "orders_paid",
    description: "Orders paid",
    unit: "count",
    value: { view: "v_orders", agg: "count", where: paid, period: paidAt, city: true },
  },
  {
    key: "revenue",
    description: "Agreed amount of the orders paid, centavos",
    unit: "cents",
    value: {
      view: "v_orders",
      agg: "sum",
      column: "final_amount_cents",
      where: paid,
      period: paidAt,
      city: true,
    },
  },
  {
    key: "avg_ticket",
    description: "Average agreed amount of the orders paid, centavos",
    unit: "cents",
    value: {
      view: "v_orders",
      agg: "sum",
      column: "final_amount_cents",
      where: paid,
      period: paidAt,
      city: true,
    },
    per: { view: "v_orders", agg: "count", where: paid, period: paidAt, city: true },
  },
  {
    key: "reviews_5star",
    description: "5-star reviews received",
    unit: "count",
    value: {
      view: "v_reviews",
      agg: "count",
      where: "rating = 5",
      period: { column: "received_at", type: "instant" },
      city: true,
    },
  },
  {
    key: "active_partners",
    description: "Partners active now",
    unit: "count",
    value: { view: "v_partners", agg: "count", where: "status = 'active'", period: null, city: true },
  },
  {
    key: "jobs_on_time_rate",
    description: "Share of started jobs that started within 15 minutes of their slot",
    unit: "percent",
    value: {
      view: "v_schedule",
      agg: "count",
      where: "started_at <= scheduled_at + interval '15 minutes'",
      period: { column: "scheduled_at", type: "instant" },
      city: true,
    },
    per: {
      view: "v_schedule",
      agg: "count",
      where: "started_at is not null",
      period: { column: "scheduled_at", type: "instant" },
      city: true,
    },
  },
  {
    key: "rework_rate",
    description: "Warranty cases opened per order paid in the period",
    unit: "percent",
    value: {
      view: "v_cases",
      agg: "count",
      where: "type = 'warranty'",
      period: { column: "opened_at", type: "instant" },
      city: true,
    },
    per: { view: "v_orders", agg: "count", where: paid, period: paidAt, city: true },
  },
  {
    key: "task_completion_rate",
    description: "Share of the tasks due in the period that are done",
    unit: "percent",
    value: {
      view: "v_tasks",
      agg: "count",
      where: "status = 'done'",
      period: { column: "due_date", type: "date" },
      city: false,
    },
    per: { view: "v_tasks", agg: "count", period: { column: "due_date", type: "date" }, city: false },
  },
  {
    key: "gross_margin",
    description:
      "Margin of the orders paid (after installers, consumables, travel and tax), centavos, by month",
    unit: "cents",
    value: {
      view: "v_pnl",
      agg: "sum",
      column: "gross_margin_cents",
      period: { column: "month", type: "month" },
      city: true,
    },
  },
  {
    key: "net_profit",
    description: "Income minus expenses of the ledger (cash basis), centavos, by month",
    unit: "cents",
    value: {
      view: "v_pnl",
      agg: "sum",
      column: "profit_cents",
      period: { column: "month", type: "month" },
      city: true,
    },
  },
  {
    key: "ad_spend",
    description: "Ad spend entered or imported per campaign and day, centavos; not the ledger's card charges",
    unit: "cents",
    value: channelSum("spend_cents"),
  },
  {
    key: "cac",
    description:
      "Customer acquisition cost: ad spend per order paid, centavos; over all channels it is the blended CAC, group by channel or campaign for each one's own; null when no spend was entered or no order was paid",
    unit: "cents",
    value: channelSum("spend_cents"),
    per: channelSum("paid"),
    unknownWithoutRows: true,
  },
  {
    key: "roas",
    description:
      "Return on ad spend: agreed amount of the orders paid now (not the money kept after refunds) ÷ ad spend; over all channels the revenue is every channel's, group by channel or campaign for each one's own; null when no spend was entered",
    unit: "ratio",
    value: channelSum("revenue_cents"),
    per: channelSum("spend_cents"),
    cases: channelSum("paid"),
  },
  {
    key: "web_sessions",
    description: "Visits to the site, as Google Analytics counts them; the last two days are not final",
    unit: "count",
    value: trafficSum("sessions"),
  },
  {
    key: "web_conversions",
    description:
      "Presses of the site's WhatsApp button, as Google Analytics counts them; n = 0 means that they are not known for any day of the period",
    unit: "count",
    value: trafficSum("whatsapp_clicks"),
  },
  {
    key: "open_cases",
    description: "Service cases not resolved now",
    unit: "count",
    value: { view: "v_cases", agg: "count", where: "status <> 'resolved'", period: null, city: true },
  },
];

export interface MetricRequest {
  metric: string;
  /** São Paulo dates, `from` included, `to` included (default: the 30 days up to today). */
  period?: { from: string; to: string };
  filters?: { city?: string };
  groupBy?: MetricGroupBy;
}

export interface MetricValue {
  /** Rounded: a percent and a ratio to 0,1, centavos and counts whole; null without a denominator. */
  value: number | null;
  /** The numerator and denominator (or the value alone). */
  counts: { value: number; per?: number };
  /** Cases behind the number: the denominator, the orders of a ratio of money, or the rows counted. */
  n: number;
  /** A rate or average on fewer than `MIN_N` cases. */
  fewData: boolean;
}

export interface MetricAnswer extends MetricValue {
  metric: string;
  unit: MetricUnit;
  period: { from: string; to: string } | null;
  groups?: (MetricValue & { group: string })[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CITY = /^[a-z0-9-]{1,40}$/;

function isoDay(d: Date): string {
  return new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * The whole months a period touches: from the first day of `from`'s month to the
 * last day of `to`'s month. A metric counted by month answers for these dates,
 * so the answer names the period it really covers.
 */
export function wholeMonths(period: { from: string; to: string }): { from: string; to: string } {
  const [y, m] = period.to.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    from: `${period.from.slice(0, 7)}-01`,
    to: `${period.to.slice(0, 7)}-${String(last).padStart(2, "0")}`,
  };
}

/** The metric's definition, or INVALID naming the known ones. */
export function metricOf(key: string): MetricDefinition {
  const found = metricDefinitions.find((m) => m.key === key);
  if (!found)
    throw new ReportingError(
      "INVALID",
      `Unknown metric "${key}"; known: ${metricDefinitions.map((m) => m.key).join(", ")}`,
    );
  return found;
}

/** Roles that may read every view a metric uses. */
export function metricRoles(def: MetricDefinition): Role[] {
  const views = [def.value, def.per, def.cases].flatMap((part) => (part ? [part.view] : []));
  const of = (name: string) => reportingViews.find((v) => v.name === name)?.roles ?? [];
  return of(views[0]).filter((r) => views.every((v) => of(v).includes(r)));
}

function groupExpr(part: Part, groupBy: MetricGroupBy | undefined): SQL {
  if (!groupBy) return sql`''`;
  if (groupBy === "city") {
    if (!part.city) throw new ReportingError("INVALID", "This metric has no city");
    return sql`coalesce(city, '')`;
  }
  if (groupBy === "channel" || groupBy === "campaign") {
    if (!part.channel) throw new ReportingError("INVALID", "This metric has no channel");
    return groupBy === "channel" ? sql`coalesce(channel, '')` : sql`coalesce(campaign_code, '')`;
  }
  if (!part.period) throw new ReportingError("INVALID", "A metric of now cannot be grouped by time");
  const col = sql.raw(part.period.column);
  if (part.period.type === "month" && (groupBy === "day" || groupBy === "week"))
    throw new ReportingError("INVALID", "This metric is counted by month");
  const local = part.period.type === "instant" ? sql`(${col} at time zone 'America/Sao_Paulo')` : col;
  return groupBy === "day" ? sql`(${local})::date::text` : sql`date_trunc(${groupBy}, ${local})::date::text`;
}

async function runPart(
  tx: DbExecutor,
  part: Part,
  period: { from: string; to: string },
  city: string | undefined,
  groupBy: MetricGroupBy | undefined,
): Promise<Map<string, { v: number; n: number }>> {
  const conditions: SQL[] = [];
  if (part.where) conditions.push(sql.raw(`(${part.where})`));
  if (part.period) {
    const col = sql.raw(part.period.column);
    conditions.push(
      part.period.type === "instant"
        ? sql`${col} >= (${period.from}::date)::timestamp at time zone 'America/Sao_Paulo' and ${col} < (${period.to}::date + 1)::timestamp at time zone 'America/Sao_Paulo'`
        : part.period.type === "month"
          ? // `period` is already whole months here (see `wholeMonths`).
            sql`${col} >= ${period.from}::date and ${col} <= ${period.to}::date`
          : sql`${col} >= ${period.from}::date and ${col} < ${period.to}::date + 1`,
    );
  }
  if (city) {
    if (!part.city) throw new ReportingError("INVALID", "This metric has no city");
    conditions.push(sql`city = ${city}`);
  }
  const agg = part.agg === "sum" ? sql.raw(`coalesce(sum(${part.column}), 0)`) : sql`count(*)`;
  const where = conditions.length > 0 ? sql`where ${sql.join(conditions, sql` and `)}` : sql``;
  const g = groupExpr(part, groupBy);
  const { rows } = await tx.execute<{ g: string; v: string; n: string }>(
    sql`select ${g} as g, ${agg} as v, count(*) as n from ${sql.raw(`${REPORTING_SCHEMA}.${part.view}`)} ${where} group by 1`,
  );
  return new Map(rows.map((r) => [r.g, { v: Number(r.v), n: Number(r.n) }]));
}

function valueOf(
  def: MetricDefinition,
  value: { v: number; n: number },
  per?: { v: number },
  cases?: { v: number },
): MetricValue {
  if (!def.per) {
    const v = def.unit === "cents" || def.unit === "count" ? Math.round(value.v) : value.v;
    return { value: v, counts: { value: v }, n: value.n, fewData: false };
  }
  const d = per?.v ?? 0;
  const ratio = d > 0 && !(def.unknownWithoutRows && value.n === 0) ? value.v / d : null;
  const n = def.cases ? (cases?.v ?? 0) : d;
  const rounded = (r: number) =>
    def.unit === "percent"
      ? Math.round(r * 1000) / 10
      : def.unit === "ratio"
        ? Math.round(r * 10) / 10
        : Math.round(r);
  return {
    value: ratio === null ? null : rounded(ratio),
    counts: { value: value.v, per: d },
    n,
    fewData: n < MIN_N,
  };
}

/** Answers `query_metrics` for `personId`. */
export async function queryMetrics(
  db: AgentDb,
  personId: string,
  request: MetricRequest,
  now: Date = new Date(),
): Promise<MetricAnswer> {
  const def = metricOf(request.metric);
  const today = isoDay(now);
  const period = request.period ?? {
    from: isoDay(new Date(now.getTime() - 29 * 86_400_000)),
    to: today,
  };
  if (!DATE.test(period.from) || !DATE.test(period.to) || period.from > period.to)
    throw new ReportingError("INVALID", "The period is two dates YYYY-MM-DD, from not after to");
  // A metric counted by month covers whole months; the answer says so.
  const counted = def.value.period?.type === "month" ? wholeMonths(period) : period;
  const city = request.filters?.city;
  if (city !== undefined && !CITY.test(city)) throw new ReportingError("INVALID", "Unknown city");
  const groupBy = request.groupBy;
  if (groupBy !== undefined && !GROUPS.includes(groupBy))
    throw new ReportingError("INVALID", "group_by is city, day, week, month, channel or campaign");

  return asAgent(db, personId, 5000, async (tx, role) => {
    if (!metricRoles(def).includes(role))
      throw new ReportingError("NOT_ALLOWED", `The metric "${def.key}" is not available to this role`);
    const values = await runPart(tx, def.value, counted, city, groupBy);
    const pers = def.per ? await runPart(tx, def.per, counted, city, groupBy) : undefined;
    const cases = def.cases ? await runPart(tx, def.cases, counted, city, groupBy) : undefined;
    const total = (m: Map<string, { v: number; n: number }>) =>
      [...m.values()].reduce((a, b) => ({ v: a.v + b.v, n: a.n + b.n }), { v: 0, n: 0 });
    const answer: MetricAnswer = {
      metric: def.key,
      unit: def.unit,
      period: def.value.period ? counted : null,
      ...valueOf(def, total(values), pers && total(pers), cases && total(cases)),
    };
    if (groupBy) {
      const none = { v: 0, n: 0 };
      const keys = [...new Set([...values.keys(), ...(pers?.keys() ?? []), ...(cases?.keys() ?? [])])].sort();
      answer.groups = keys.map((group) => ({
        group,
        ...valueOf(
          def,
          values.get(group) ?? none,
          pers && (pers.get(group) ?? none),
          cases && (cases.get(group) ?? none),
        ),
      }));
    }
    return answer;
  });
}
