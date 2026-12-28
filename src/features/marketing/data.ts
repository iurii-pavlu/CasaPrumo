/**
 * What Marketing reads (B-06c), loaded on the server from a repository and
 * handed to the screen. The campaigns and their spend are real with the
 * database (C-01, C-04). The channels, events and site visits (C-12, C-24) and
 * social reach (D5) are not yet, so both sources serve the demo set for them.
 */
import type { ChannelWeek, MarketingEvent, marketingPeriod, siteWeeks, socialWeek } from "@/demo/marketing";
import type { CsvColumns } from "./ad-csv";
import type { AdSyncStatus, CsvChannel, SpendDay } from "./ad-spend";
import type { CampaignContractor, CampaignRow } from "./campaign-logic";

export interface MarketingData {
  /** The week the numbers cover. */
  period: typeof marketingPeriod;
  channelWeeks: readonly ChannelWeek[];
  siteWeeks: typeof siteWeeks;
  events: readonly MarketingEvent[];
  campaigns: readonly CampaignRow[];
  /** The latest days of spend of each campaign, newest first (C-04). */
  spendDays: readonly SpendDay[];
  /** The columns of the last CSV of each platform, matched once and remembered. */
  csvColumns: Partial<Record<CsvChannel, CsvColumns>>;
  /** How the automatic read of each platform stands; empty while none is connected (C-20). */
  adSync: readonly AdSyncStatus[];
  /** Ads contractors a campaign may name. */
  contractors: readonly CampaignContractor[];
  /** The company's number for the wa.me links (digits with the country code); null while not set. */
  whatsappDigits: string | null;
  /** True with the database: campaigns are saved on the server; false in the demo. */
  onServer: boolean;
  socialWeek: typeof socialWeek;
}
