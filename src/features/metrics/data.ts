/**
 * What Metrics reads (B-06c), loaded on the server from a repository (the demo
 * set or the database) and handed to the screen through `MetricsDataProvider`.
 * With the database the 7-day funnel, the OMTM card with its trend and the
 * channels' counts are counted from `metric_events` (B-34); ad spend, GA4, AI
 * visibility, alerts, experiments and unit economics have no table before
 * Phase C, so they stay on the demo set until then.
 */
import type {
  aiVisibility,
  closedAlerts,
  dataSources,
  Experiment,
  leadingIndicators,
  MetricsAlert,
  MetricsChannel,
  MetricsChannelId,
  thresholds,
  unitEconomics,
} from "@/demo/metrics";
import type { Funnel } from "@/demo/types";

/** The sprint's main metric: leads with an agreed quote over the last 7 days (B-34b). */
export interface OmtmData {
  agreed: number;
  leads: number;
  targetPercent: number;
  alertBelowPercent: number;
  /** Percentage points against the 7 days before; null when either week had no lead. */
  changeVsLastWeekPp: number | null;
}

/** Rolling 7-day share per day (ISO date); null on a day whose 7 days had no lead. */
export interface OmtmTrendPoint {
  date: string;
  percent: number | null;
}

export interface MetricsData {
  /** Funnel of the last 7 days, all cities. */
  funnel: Funnel;
  omtm: OmtmData;
  omtmTrend: readonly OmtmTrendPoint[];
  channels: readonly MetricsChannel[];
  cacLimitsCents: Partial<Record<MetricsChannelId, number>>;
  alerts: readonly MetricsAlert[];
  leading: typeof leadingIndicators;
  aiVisibility: typeof aiVisibility;
  experimentOfWeek: Experiment;
  pastExperiments: readonly Experiment[];
  unitEconomics: typeof unitEconomics;
  dataSources: typeof dataSources;
  thresholds: typeof thresholds;
  closedAlerts: typeof closedAlerts;
}
