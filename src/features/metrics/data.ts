/**
 * What Metrics reads (B-06c), loaded on the server from a repository (the demo
 * set or the database) and handed to the screen through `MetricsDataProvider`.
 * With the database the 7-day funnel and the OMTM card with its trend are
 * counted from `metric_events` (B-34), the channels and unit economics from
 * `v_channel_performance` and the margin snapshots (C-07); the freshness strip
 * from the sources themselves (C-13); GA4, AI visibility, alerts and
 * experiments stay on the demo set until their Phase C tasks.
 */
import type {
  aiVisibility,
  closedAlerts,
  Experiment,
  leadingIndicators,
  MetricsAlert,
  MetricsChannel,
  MetricsChannelId,
  thresholds,
} from "@/demo/metrics";
import type { Funnel } from "@/demo/types";
import type { MetricDefinition } from "./definitions";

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

/** What a customer cost: ad spend over orders paid, with both counts behind it (C-07). */
export interface CacFigure {
  /** Null: no spend was entered for the period, which is not R$ 0. */
  spendCents: number | null;
  /** Orders paid in the period. */
  paid: number;
  /**
   * The last day with spend entered (ISO date) when that is before yesterday:
   * later orders have no spend against them yet, so the CAC looks too low.
   */
  spendLate?: string | null;
}

/** The average paid order with a margin snapshot, before ad cost; whole centavos. */
export interface OrderMarginAverage {
  /** Orders averaged. */
  orders: number;
  revenueCents: number;
  installerCents: number;
  consumablesCents: number;
  travelCents: number;
  taxCents: number;
  marginCents: number;
}

/** Unit economics of the current sprint so far (S-17, KR S4.2). */
export interface UnitEconomics {
  paidOrders: number;
  /** Null without a paid order. */
  avgTicketCents: number | null;
  /**
   * Null while no paid order has a margin; "hidden" for a reader who is not the
   * owner (the margin is owner-only, docs/BACKEND.md §4.5).
   */
  margin: OrderMarginAverage | null | "hidden";
  /** All ad spend over all paid orders, whatever their channel. */
  blended: CacFigure;
  /** The channels with ad spend, in the screen's order. */
  channels: readonly (CacFigure & { channel: MetricsChannelId })[];
  marginToCacNorm: number;
}

export const dataSourceIds = [
  "meta",
  "googleAds",
  "ga4",
  "manychat",
  "ai",
  "pix",
  "whatsapp",
  "gbp",
  "panel",
] as const;
export type DataSourceId = (typeof dataSourceIds)[number];

/** One source of the freshness strip (BACKEND §20.3); its text is `metrics.sources.note.<note>`. */
export interface DataSource {
  id: DataSourceId;
  /**
   * `ok`: it syncs and is on time; `manual`: people type it; `waiting`: nothing comes from it yet;
   * `stale`: it should be fresher than it is (the warning).
   */
  status: "ok" | "manual" | "waiting" | "stale";
  note:
    | "synced"
    | "typed"
    | "csv"
    | "leads"
    | "noSpend"
    | "runningNoSpend"
    | "noLeads"
    | "notConnected"
    | "waitingApi"
    | "testMode"
    | "noJobs"
    | "never";
  /** The last sync or entry, null when there was none. */
  at?: string | null;
  /** The last day with ad spend (ISO date). */
  through?: string | null;
}

export interface MetricsData {
  /** The registry (C-11), for «Как считается»; a manager gets it without the margin and profit. */
  definitions: readonly MetricDefinition[];
  /** Funnel of the last 7 days, all cities. */
  funnel: Funnel;
  omtm: OmtmData;
  omtmTrend: readonly OmtmTrendPoint[];
  /** The last 7 days, today included. */
  channels: readonly MetricsChannel[];
  cacLimitsCents: Partial<Record<MetricsChannelId, number>>;
  alerts: readonly MetricsAlert[];
  leading: typeof leadingIndicators;
  aiVisibility: typeof aiVisibility;
  experimentOfWeek: Experiment;
  pastExperiments: readonly Experiment[];
  unitEconomics: UnitEconomics;
  /** São Paulo day the page was read (ISO date), so «сегодня» needs no clock in the browser. */
  today: string;
  /** Where the numbers come from and how fresh they are (C-13). */
  dataSources: readonly DataSource[];
  thresholds: typeof thresholds;
  closedAlerts: typeof closedAlerts;
}
