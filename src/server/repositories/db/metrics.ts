/**
 * Metrics from PostgreSQL (B-06c): the 7-day funnel counted from the one
 * event stream (`metric_events`, BACKEND §20.1). The core flows write those
 * events from B-34 on, so until then the funnel shows what was recorded (none
 * after a fresh seed). OMTM, channels, alerts, AI visibility, experiments and
 * unit economics have no table before B-34 and Phase C: they stay on the demo
 * set.
 */
import { and, count, gte, lt } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { Funnel } from "@/demo/types";
import type { MetricsData } from "@/features/metrics/data";
import type { DbExecutor } from "@/server/audit/types";
import { demoMetricsData } from "../demo";

type FunnelStage = (typeof schema.funnelStage.enumValues)[number];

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
  const from = new Date(now.getTime() - 7 * 86_400_000);
  const rows = await db
    .select({ stage: schema.metricEvents.stage, n: count() })
    .from(schema.metricEvents)
    .where(and(gte(schema.metricEvents.ts, from), lt(schema.metricEvents.ts, now)))
    .groupBy(schema.metricEvents.stage);
  return funnelOf(rows);
}

export async function loadMetricsData(db: DbExecutor, now: Date = new Date()): Promise<MetricsData> {
  return { ...demoMetricsData, funnel: await funnelLast7Days(db, now) };
}
