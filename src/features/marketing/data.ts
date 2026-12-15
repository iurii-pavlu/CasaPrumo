/**
 * What Marketing reads (B-06c), loaded on the server from a repository and
 * handed to the screen. Ad spend, campaigns, site visits and social reach have
 * no tables before Phase C (C1 ad spend, C2 GA4) and D5 (social), so both
 * sources serve the demo set for them until then; only the source switch
 * moves here now, and the screen no longer imports `src/demo/`.
 */
import type {
  Campaign,
  ChannelWeek,
  MarketingEvent,
  marketingPeriod,
  siteWeeks,
  socialWeek,
} from "@/demo/marketing";

export interface MarketingData {
  /** The week the numbers cover. */
  period: typeof marketingPeriod;
  channelWeeks: readonly ChannelWeek[];
  siteWeeks: typeof siteWeeks;
  events: readonly MarketingEvent[];
  campaigns: readonly Campaign[];
  socialWeek: typeof socialWeek;
}
