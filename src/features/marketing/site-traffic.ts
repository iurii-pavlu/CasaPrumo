/**
 * The site's visits as Marketing shows them (C-24): the figures of a period
 * from its days. Pure, shared by the card and the server.
 */
import type { CityId } from "@/demo/types";

/**
 * How many days each read takes again: Google finishes a day within 48 hours,
 * takes some data up to 7 days late and moves credit between sources for up
 * to 12 (Analytics Help «Data freshness»).
 */
export const TRAFFIC_REREAD_DAYS = 14;

/** Yesterday and the day before: Google is still counting them. */
export const UNSETTLED_DAYS = 2;

/** Why the last read failed; the card has a sentence for each. */
export const siteSyncErrorCodes = [
  "CONFIG_INVALID",
  "ACCESS_DENIED",
  "RATE_LIMITED",
  "UNAVAILABLE",
  "REQUEST_REFUSED",
  "RESPONSE_INVALID",
  "TIME_ZONE",
  "VERSION_RETIRED",
  "INTERNAL",
] as const;
export type SiteSyncErrorCode = (typeof siteSyncErrorCodes)[number];

/** What one day holds; null = not known, never zero. The assistants' part is in the first two figures too. */
export interface DayTraffic {
  sessions: number;
  whatsappClicks: number | null;
  aiSessions: number | null;
  aiWhatsappClicks: number | null;
}

export interface SiteDay extends DayTraffic {
  date: string;
  /** The demo's landing page of one city; null: the site is counted whole. */
  cityId: CityId | null;
}

export interface SiteTraffic {
  /** Null: Google Analytics is not connected, or not any more. */
  sync: {
    /** The last whole read and the last day it covered; null before the first one. */
    last: { readAt: string; through: string } | null;
    /** The last whole read is older than 26 hours (docs/BACKEND.md §20.3). */
    stale: boolean;
    /** Days whose figures Google kept back at the last read. */
    leftOut: number;
    /** The reads fail since then; null once one went well. */
    error: { code: SiteSyncErrorCode; at: string } | null;
  } | null;
  /** The known days of the last months, in any order. */
  days: readonly SiteDay[];
}

export interface SiteFiguresOf {
  /** Days of the period with figures. */
  days: number;
  sessions: number;
  /** Null: not known for any day of the period. */
  whatsappClicks: number | null;
  /** Visits of the days whose presses are known: what the conversion is counted from. */
  clickSessions: number;
  aiSessions: number | null;
}

const add = (sum: number | null, value: number | null) => (value === null ? sum : (sum ?? 0) + value);

/** Does a period up to `to` hold a day that was still being counted when `through` was read? */
export const isUnsettled = (to: string, through: string): boolean =>
  Date.parse(through) - Date.parse(to) < UNSETTLED_DAYS * 86_400_000;

/** The period's figures from its known days; null when none of them is known. */
export function siteFigures(
  days: readonly SiteDay[],
  { from, to }: { from: string; to: string },
  city: CityId | "all",
): SiteFiguresOf | null {
  const own = days.filter(
    (d) => d.date >= from && d.date <= to && (city === "all" || d.cityId === null || d.cityId === city),
  );
  if (own.length === 0) return null;
  return own.reduce<SiteFiguresOf>(
    (sum, d) => ({
      days: sum.days + 1,
      sessions: sum.sessions + d.sessions,
      whatsappClicks: add(sum.whatsappClicks, d.whatsappClicks),
      clickSessions: sum.clickSessions + (d.whatsappClicks === null ? 0 : d.sessions),
      aiSessions: add(sum.aiSessions, d.aiSessions),
    }),
    { days: 0, sessions: 0, whatsappClicks: null, clickSessions: 0, aiSessions: null },
  );
}
