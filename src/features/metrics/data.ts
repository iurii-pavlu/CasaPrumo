/**
 * What Metrics reads (B-06c), loaded on the server from a repository (the demo
 * set or the database) and handed to the screen through `MetricsDataProvider`.
 * With the database the 7-day funnel, the OMTM card with its trend and the
 * channels' counts are counted from `metric_events` (B-34), the AI visibility
 * card from the recorded checks (C-21); ad spend, GA4, alerts, experiments and
 * unit economics stay on the demo set until their Phase C tasks.
 */
import type {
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
import type { AiVisibilityData } from "@/lib/ai-visibility";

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
  aiVisibility: AiVisibilityData;
  experimentOfWeek: Experiment;
  pastExperiments: readonly Experiment[];
  unitEconomics: typeof unitEconomics;
  dataSources: typeof dataSources;
  thresholds: typeof thresholds;
  closedAlerts: typeof closedAlerts;
}
