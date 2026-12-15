/**
 * What Metrics reads (B-06c), loaded on the server from a repository (the demo
 * set or the database) and handed to the screen through `MetricsDataProvider`.
 * With the database only the 7-day funnel is counted from `metric_events`; the
 * rest has no table before Phase C (ads, GA4, AI visibility) and B-34 (OMTM,
 * channels), so it stays on the demo set until then.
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
  omtm,
  omtmTrend,
  thresholds,
  unitEconomics,
} from "@/demo/metrics";
import type { Funnel } from "@/demo/types";

export interface MetricsData {
  /** Funnel of the last 7 days, all cities. */
  funnel: Funnel;
  omtm: typeof omtm;
  omtmTrend: typeof omtmTrend;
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
