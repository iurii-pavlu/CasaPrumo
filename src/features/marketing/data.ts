/**
 * What Marketing reads (B-06c), loaded on the server from a repository and
 * handed to the screen. With the database the campaigns and their spend (C-01,
 * C-04), the channels, the city card and the events (C-12) are real; the site
 * card says there is no site until GA4 (C-24) and «Соцсети» has no figures
 * until the accounts are connected (D5). The demo has the mockup's week.
 */
import type { siteWeeks, socialWeek } from "@/demo/marketing";
import type { CityId } from "@/demo/types";
import type { CsvColumns } from "./ad-csv";
import type { CsvChannel, SpendDay } from "./ad-spend";
import type { CampaignContractor, CampaignRow } from "./campaign-logic";
import type { MarketingFeed } from "./events";
import type { ChannelFigures, Figures } from "./logic";

/** The period selector of S-16, in its order. */
export type PeriodId = "lastWeek" | "sprint" | "days30";

/** The figures of one period (C-12). */
export interface MarketingPeriod {
  id: PeriodId;
  /** São Paulo days, both included. */
  from: string;
  to: string;
  /** One row per channel and city; city null: spend of a campaign of every city. */
  channels: readonly ChannelFigures[];
  /** The same figures by campaign code, all cities together. */
  campaigns: Readonly<Record<string, Figures>>;
}

export interface MarketingData {
  /** At least the last week; the first is shown on arrival. */
  periods: readonly [MarketingPeriod, ...MarketingPeriod[]];
  /** Null: there is no site to measure yet (C-24). */
  siteWeeks: typeof siteWeeks | null;
  feed: MarketingFeed;
  campaigns: readonly CampaignRow[];
  /** The latest days of spend of each campaign, newest first (C-04). */
  spendDays: readonly SpendDay[];
  /** The columns of the last CSV of each platform, matched once and remembered. */
  csvColumns: Partial<Record<CsvChannel, CsvColumns>>;
  /** Ads contractors a campaign may name. */
  contractors: readonly CampaignContractor[];
  /** The company's number for the wa.me links (digits with the country code); null while not set. */
  whatsappDigits: string | null;
  /** True with the database: campaigns are saved on the server; false in the demo. */
  onServer: boolean;
  /** Null: no social account is connected yet (D5). */
  socialWeek: typeof socialWeek | null;
}

/** Whether an event or figure of `cityId` belongs to the chosen city tab. */
export const ofCity = (cityId: CityId | null, city: CityId | "all"): boolean =>
  city === "all" || cityId === null || cityId === city;
