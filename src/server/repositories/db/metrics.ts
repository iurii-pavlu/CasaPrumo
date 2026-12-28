/**
 * Metrics from PostgreSQL, counted from the one event stream (`metric_events`,
 * BACKEND §20.1), which the core flows write since B-34a, and since C-07 from
 * the view `v_channel_performance` (§11.1).
 *
 * - The 7-day funnel (B-06c), all cities.
 * - The OMTM card (B-34b): leads with an agreed quote over the São Paulo
 *   days of the last week (today and the 6 before), the change against the
 *   7 days before, and the rolling 7-day share of each of the last 12 days.
 *   The target is the sprint's OMTM key result (else 25 %); the alert line
 *   stays the demo threshold until alert rules exist (Phase C).
 * - The channels (B-34b, C-07): ad spend, dialogs, leads, agreed, orders paid
 *   and their amount by lead source, over the same 7 days as the OMTM card.
 * - Unit economics (C-07): the current sprint so far; the margin for the
 *   owner only.
 * - The AI visibility card (C-21): `src/server/ai-visibility/load.ts`.
 *
 * Alerts, experiments, data sources and thresholds have no table before their
 * Phase C tasks: they stay on the demo set.
 */
import { and, count, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { MetricsChannel, MetricsChannelId } from "@/demo/metrics";
import type { Funnel } from "@/demo/types";
import type {
  MetricsData,
  OmtmData,
  OmtmTrendPoint,
  OrderMarginAverage,
  UnitEconomics,
} from "@/features/metrics/data";
import { lateSpendDay, pct } from "@/features/metrics/logic";
import { loadAiVisibility } from "@/server/ai-visibility/load";
import type { DbExecutor } from "@/server/audit/types";
import { LEAD_TO_AGREED_QUOTE_METRIC } from "@/server/goals/metric-keys";
import {
  loadAverageMargin,
  loadSourcePerformance,
  type LeadSource,
  type SourcePerformance,
} from "@/server/metrics/channels";
import { demoMetricsData } from "../demo";
import { currentSprint, krScreenValue } from "./goals";
import { localDate } from "./shared";

type FunnelStage = (typeof schema.funnelStage.enumValues)[number];

const DAY_MS = 86_400_000;
/** Days on the OMTM trend line. */
export const TREND_DAYS = 12;
/** The target when the sprint has no OMTM key result (BACKEND §20.2: 25 %). */
const DEFAULT_TARGET_PERCENT = 25;
/** Margin of one order ÷ CAC: at least this many times (BACKEND §20.2). */
const MARGIN_TO_CAC_NORM = 3;

/** Funnel step of each stage; repeat orders and referral leads are not steps of this funnel. */
const stepOf: Partial<Record<FunnelStage, keyof Funnel>> = {
  dialog_started: "dialogs",
  lead_qualified: "leads",
  quote_sent: "quotes",
  quote_accepted: "agreed",
  paid: "paid",
  review_5star: "reviews",
};

/** The funnel from event counts per stage. */
export function funnelOf(counts: readonly { stage: FunnelStage; n: number }[]): Funnel {
  const funnel: Funnel = { dialogs: 0, leads: 0, quotes: 0, agreed: 0, paid: 0, reviews: 0 };
  for (const { stage, n } of counts) {
    const step = stepOf[stage];
    if (step) funnel[step] += n;
  }
  return funnel;
}

/** Events of the 7 days up to `now`, all cities. */
export async function funnelLast7Days(db: DbExecutor, now: Date): Promise<Funnel> {
  const from = new Date(now.getTime() - 7 * DAY_MS);
  const rows = await db
    .select({ stage: schema.metricEvents.stage, n: count() })
    .from(schema.metricEvents)
    .where(and(gte(schema.metricEvents.ts, from), lt(schema.metricEvents.ts, now)))
    .groupBy(schema.metricEvents.stage);
  return funnelOf(rows);
}

/** ISO date `days` after `day`. */
function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Leads and agreed quotes per São Paulo day. */
export interface DayCounts {
  day: string;
  leads: number;
  agreed: number;
}

/**
 * The OMTM over the 7 days ending `today` (today included), the change against
 * the 7 days before, and the rolling share of each of the last `TREND_DAYS`
 * days. `days` may skip days without events.
 */
export function omtmOf(
  days: readonly DayCounts[],
  today: string,
  targetPercent: number,
  alertBelowPercent: number,
): { omtm: OmtmData; trend: OmtmTrendPoint[] } {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const week = (last: string) => {
    let leads = 0;
    let agreed = 0;
    for (let i = 0; i < 7; i++) {
      const d = byDay.get(addDays(last, -i));
      leads += d?.leads ?? 0;
      agreed += d?.agreed ?? 0;
    }
    return { leads, agreed };
  };
  const now = week(today);
  const before = week(addDays(today, -7));
  const nowPct = pct(now.agreed, now.leads);
  const beforePct = pct(before.agreed, before.leads);
  const trend: OmtmTrendPoint[] = [];
  for (let i = TREND_DAYS - 1; i >= 0; i--) {
    const day = addDays(today, -i);
    const w = week(day);
    trend.push({ date: day, percent: pct(w.agreed, w.leads) });
  }
  return {
    omtm: {
      agreed: now.agreed,
      leads: now.leads,
      targetPercent,
      alertBelowPercent,
      changeVsLastWeekPp: nowPct === null || beforePct === null ? null : nowPct - beforePct,
    },
    trend,
  };
}

/** The Metrics channel a lead source belongs to. */
export const channelOfSource: Record<LeadSource, MetricsChannelId> = {
  ig_ads: "metaWhatsapp",
  instagram_dm: "instagramBot",
  google_ads: "googleAds",
  google_maps: "googleMaps",
  referral: "referrals",
  ai_assistant: "aiAssistants",
  partner: "partnersB2b",
  site: "other",
  other: "other",
};

const CHANNEL_ORDER: readonly MetricsChannelId[] = [
  "metaWhatsapp",
  "instagramBot",
  "googleAds",
  "googleMaps",
  "referrals",
  "aiAssistants",
  "partnersB2b",
  "other",
];

const earliest = (a: string | null, b: string | null) => (a === null ? b : b === null || a < b ? a : b);

/**
 * Every channel in the screen's order. The site, «other» and rows with no
 * source share the last one, shown only when it holds something: with it the
 * rows add up to all spend and all orders, so the total's CAC is the blended
 * one `query_metrics` gives.
 */
export function channelsOf(rows: readonly SourcePerformance[], today: string): MetricsChannel[] {
  const channels = CHANNEL_ORDER.map((channel): MetricsChannel => {
    const own = rows.filter((r) => (r.source ? channelOfSource[r.source] : "other") === channel);
    const add = (key: "dialogs" | "leads" | "agreed" | "paid" | "revenueCents") =>
      own.reduce((total, r) => total + r[key], 0);
    return {
      channel,
      spendCents: own.reduce<number | null>(
        (total, r) => (r.spendCents === null ? total : (total ?? 0) + r.spendCents),
        null,
      ),
      spendLate: own.reduce<string | null>(
        (day, r) => earliest(day, lateSpendDay(r.spendThrough, today)),
        null,
      ),
      dialogs: add("dialogs"),
      leads: add("leads"),
      agreed: add("agreed"),
      paid: add("paid"),
      revenueCents: add("revenueCents"),
    };
  });
  return channels.filter(
    (c) => c.channel !== "other" || c.spendCents !== null || c.dialogs + c.leads + c.agreed + c.paid > 0,
  );
}

/** Unit economics of a period from its channels (all of them, `channelsOf`) and average margin. */
export function unitEconomicsOf(
  channels: readonly MetricsChannel[],
  margin: OrderMarginAverage | null | "hidden",
): UnitEconomics {
  const paid = channels.reduce((total, c) => total + c.paid, 0);
  const revenueCents = channels.reduce((total, c) => total + c.revenueCents, 0);
  const withSpend = channels.filter((c) => c.spendCents !== null);
  return {
    paidOrders: paid,
    avgTicketCents: paid > 0 ? Math.round(revenueCents / paid) : null,
    margin,
    blended: {
      spendCents:
        withSpend.length > 0 ? withSpend.reduce((total, c) => total + (c.spendCents ?? 0), 0) : null,
      paid,
      spendLate: withSpend.reduce<string | null>((day, c) => earliest(day, c.spendLate ?? null), null),
    },
    channels: withSpend.map(({ channel, spendCents, paid, spendLate }) => ({
      channel,
      spendCents,
      paid,
      spendLate,
    })),
    marginToCacNorm: MARGIN_TO_CAC_NORM,
  };
}

/** The sprint's OMTM target in percent, from its key result bound to the OMTM metric. */
async function omtmTarget(db: DbExecutor, now: Date): Promise<number> {
  const { sprint } = await currentSprint(db, now);
  if (!sprint) return DEFAULT_TARGET_PERCENT;
  const metric = sprint.omtmMetricKey ?? LEAD_TO_AGREED_QUOTE_METRIC;
  const [kr] = await db
    .select({ unit: schema.keyResults.unit, target: schema.keyResults.targetValue })
    .from(schema.keyResults)
    .innerJoin(schema.objectives, eq(schema.objectives.id, schema.keyResults.objectiveId))
    .where(
      and(
        eq(schema.objectives.sprintId, sprint.id),
        eq(schema.keyResults.metricBinding, metric),
        isNull(schema.keyResults.deletedAt),
        eq(schema.keyResults.isLater, false),
        isNull(schema.objectives.deletedAt),
      ),
    )
    .limit(1);
  return kr && kr.unit === "percent" ? krScreenValue(kr.unit, kr.target) : DEFAULT_TARGET_PERCENT;
}

/** Call it inside `withRowScope`: the channels and the margin are read under the reader's row scope. */
export async function loadMetricsData(
  db: DbExecutor,
  now: Date = new Date(),
  /** The owner alone reads the margin (BACKEND §4.5). */
  { margin = false }: { margin?: boolean } = {},
): Promise<MetricsData> {
  const today = localDate(now);
  // Trend days need the 6 days before the first one, and the change the week before this one.
  const firstDay = addDays(today, -(TREND_DAYS - 1 + 6));
  const day = sql<string>`to_char(${schema.metricEvents.ts} at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')`;
  const dayRows = await db
    .select({ day, stage: schema.metricEvents.stage, n: count() })
    .from(schema.metricEvents)
    .where(
      and(
        inArray(schema.metricEvents.stage, ["lead_qualified", "quote_accepted"]),
        gte(schema.metricEvents.ts, new Date(`${firstDay}T00:00:00-03:00`)),
        lt(schema.metricEvents.ts, now),
      ),
    )
    .groupBy(day, schema.metricEvents.stage);
  const days = new Map<string, DayCounts>();
  for (const row of dayRows) {
    const d = days.get(row.day) ?? { day: row.day, leads: 0, agreed: 0 };
    if (row.stage === "lead_qualified") d.leads += row.n;
    else d.agreed += row.n;
    days.set(row.day, d);
  }
  const alert =
    demoMetricsData.thresholds.find((t) => t.id === "omtmAlert")?.value ??
    demoMetricsData.omtm.alertBelowPercent;
  const { omtm, trend } = omtmOf([...days.values()], today, await omtmTarget(db, now), alert);

  const { sprint } = await currentSprint(db, now);
  // The sprint so far, up to its last day as its key results (B-51b); before any sprint is entered,
  // the 7 days of the channels.
  const soFar = sprint
    ? { from: sprint.startsOn, to: sprint.endsOn < today ? sprint.endsOn : today }
    : { from: addDays(today, -6), to: today };

  return {
    ...demoMetricsData,
    funnel: await funnelLast7Days(db, now),
    omtm,
    omtmTrend: trend,
    channels: channelsOf(await loadSourcePerformance(db, { from: addDays(today, -6), to: today }), today),
    unitEconomics: unitEconomicsOf(
      channelsOf(await loadSourcePerformance(db, soFar), soFar.to),
      margin ? await loadAverageMargin(db, soFar) : "hidden",
    ),
    aiVisibility: await loadAiVisibility(db, now),
  };
}
