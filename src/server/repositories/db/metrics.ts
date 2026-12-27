/**
 * Metrics from PostgreSQL: everything counted from the one event stream
 * (`metric_events`, BACKEND §20.1), which the core flows write since B-34a.
 *
 * - The 7-day funnel (B-06c), all cities.
 * - The OMTM card (B-34b): leads with an agreed quote over the São Paulo
 *   days of the last week (today and the 6 before), the change against the
 *   7 days before, and the rolling 7-day share of each of the last 12 days.
 *   The target is the sprint's OMTM key result (else 25 %); the alert line
 *   stays the demo threshold until alert rules exist (Phase C).
 * - The channels' counts (B-34b): dialogs, leads, agreed, paid and paid
 *   revenue of the last 7 days by lead source. Ad spend comes with the ad
 *   connectors (Phase C), so spend and CAC stay empty.
 * - The AI visibility card (C-21): `src/server/ai-visibility/load.ts`.
 *
 * Alerts, experiments, unit economics, data sources and thresholds have no
 * table before Phase C: they stay on the demo set.
 */
import { and, count, eq, gte, inArray, isNull, lt, sql, sum } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { MetricsChannel, MetricsChannelId } from "@/demo/metrics";
import type { Funnel } from "@/demo/types";
import type { MetricsData, OmtmData, OmtmTrendPoint } from "@/features/metrics/data";
import { pct } from "@/features/metrics/logic";
import { loadAiVisibility } from "@/server/ai-visibility/load";
import type { DbExecutor } from "@/server/audit/types";
import { LEAD_TO_AGREED_QUOTE_METRIC } from "@/server/goals/metric-keys";
import { demoMetricsData } from "../demo";
import { currentSprint, krScreenValue } from "./goals";
import { localDate } from "./shared";

type FunnelStage = (typeof schema.funnelStage.enumValues)[number];
type LeadSource = (typeof schema.leadSource.enumValues)[number];

const DAY_MS = 86_400_000;
/** Days on the OMTM trend line. */
export const TREND_DAYS = 12;
/** The target when the sprint has no OMTM key result (BACKEND §20.2: 25 %). */
const DEFAULT_TARGET_PERCENT = 25;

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

/** The Metrics channel a lead source belongs to; a site or "other" lead has none. */
export const channelOfSource: Partial<Record<LeadSource, MetricsChannelId>> = {
  ig_ads: "metaWhatsapp",
  instagram_dm: "instagramBot",
  google_ads: "googleAds",
  google_maps: "googleMaps",
  referral: "referrals",
  ai_assistant: "aiAssistants",
  partner: "partnersB2b",
};

const CHANNEL_ORDER: readonly MetricsChannelId[] = [
  "metaWhatsapp",
  "instagramBot",
  "googleAds",
  "googleMaps",
  "referrals",
  "aiAssistants",
  "partnersB2b",
];

/** Every channel, in the screen's order, from event counts per source and stage. */
export function channelsOf(
  rows: readonly { channel: LeadSource | null; stage: FunnelStage; n: number; valueCents: number }[],
): MetricsChannel[] {
  const channels = new Map<MetricsChannelId, MetricsChannel>(
    CHANNEL_ORDER.map((channel) => [
      channel,
      { channel, spendCents: null, dialogs: 0, leads: 0, agreed: 0, paid: 0, revenueCents: 0 },
    ]),
  );
  for (const row of rows) {
    const id = row.channel ? channelOfSource[row.channel] : undefined;
    const c = id && channels.get(id);
    if (!c) continue;
    if (row.stage === "dialog_started") c.dialogs += row.n;
    else if (row.stage === "lead_qualified") c.leads += row.n;
    else if (row.stage === "quote_accepted") c.agreed += row.n;
    else if (row.stage === "paid") {
      c.paid += row.n;
      c.revenueCents += row.valueCents;
    }
  }
  return [...channels.values()];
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

export async function loadMetricsData(db: DbExecutor, now: Date = new Date()): Promise<MetricsData> {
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

  const channelRows = await db
    .select({
      channel: schema.metricEvents.channel,
      stage: schema.metricEvents.stage,
      n: count(),
      valueCents: sum(schema.metricEvents.valueCents).mapWith(Number),
    })
    .from(schema.metricEvents)
    .where(
      and(gte(schema.metricEvents.ts, new Date(now.getTime() - 7 * DAY_MS)), lt(schema.metricEvents.ts, now)),
    )
    .groupBy(schema.metricEvents.channel, schema.metricEvents.stage);

  return {
    ...demoMetricsData,
    funnel: await funnelLast7Days(db, now),
    omtm,
    omtmTrend: trend,
    channels: channelsOf(channelRows.map((r) => ({ ...r, valueCents: r.valueCents ?? 0 }))),
    aiVisibility: await loadAiVisibility(db, now),
  };
}
