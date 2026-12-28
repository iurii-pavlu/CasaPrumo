/** What the site's analytics tell the panel (C-24, docs/BACKEND.md §20.1): numbers per day, nothing about a visitor. */
import type { AdsRange } from "@/server/ads/types";

/** Days of the property, both included. */
export type TrafficRange = AdsRange;

/** One figure per day; a day without a row is not in the map, which is not a zero (`planTraffic`). */
export interface DailyCount {
  days: ReadonlyMap<string, number>;
  /** The platform may have left rows out (to protect visitors, or into «other»), so a missing row says nothing. */
  hidden: boolean;
}

export interface TrafficReport {
  /** All visits, the property's own total. */
  sessions: DailyCount;
  /** Presses of the site's WhatsApp button. */
  whatsappClicks: DailyCount;
  /** The visits and presses that came from AI assistants: a part of the two above. */
  aiSessions: DailyCount;
  aiWhatsappClicks: DailyCount;
}

export interface SiteAnalytics {
  /** The whole answer or an `AdsError`: a caller never gets a part of it. */
  dailyTraffic(range: TrafficRange, signal?: AbortSignal): Promise<TrafficReport>;
}
