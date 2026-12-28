/** What an answer of the site's analytics does to the saved days (C-24). Pure: the rules of `web-traffic.ts`. */
import { UNSETTLED_DAYS, type DayTraffic } from "@/features/marketing/site-traffic";
import type { DailyCount, TrafficRange, TrafficReport } from "@/server/analytics/types";
import { addDays } from "./ad-sync-days";

export interface TrafficDay extends DayTraffic {
  date: string;
}

export interface TrafficPlan {
  /** The days to write, each whole. */
  changed: TrafficDay[];
  /** Days left as they were because the platform kept their figures back. */
  leftOut: string[];
}

const same = (a: DayTraffic, b: DayTraffic) =>
  a.sessions === b.sessions &&
  a.whatsappClicks === b.whatsappClicks &&
  a.aiSessions === b.aiSessions &&
  a.aiWhatsappClicks === b.aiWhatsappClicks;

const firstOf = (count: DailyCount, known: string | null): string | null =>
  [...count.days.keys(), ...(known ? [known] : [])].sort()[0] ?? null;

/**
 * Google writes no row for a day without figures, so what a missing row means
 * is decided here:
 * - no visits row → zero, but only between the first day the site was ever
 *   counted and the days Google is still working on; else nothing is known
 *   and the day stays as it is;
 * - no presses row on a day with visits → zero from the first press ever
 *   seen; before it nobody can tell «nobody pressed» from «the button does
 *   not report», so they are not known;
 * - no row for the assistants → zero.
 * Where the platform says it kept rows back, a missing row is never a zero.
 */
export function planTraffic({
  report,
  saved,
  first,
  range,
  today,
}: {
  report: TrafficReport;
  saved: readonly TrafficDay[];
  /** The first saved day, and the first with a press, of all time. */
  first: { visit: string | null; press: string | null };
  range: TrafficRange;
  today: string;
}): TrafficPlan {
  const { sessions, whatsappClicks, aiSessions, aiWhatsappClicks } = report;
  const before = new Map(saved.map((d) => [d.date, d]));
  const firstVisit = firstOf(sessions, first.visit);
  const firstPress = firstOf(whatsappClicks, first.press);
  const settled = addDays(today, -UNSETTLED_DAYS);
  const plan: TrafficPlan = { changed: [], leftOut: [] };
  const missing = (count: DailyCount) => (count.hidden ? null : 0);

  for (let date = range.from; date <= range.to; date = addDays(date, 1)) {
    let visits = sessions.days.get(date) ?? null;
    if (visits === null) {
      if (firstVisit === null || date < firstVisit || date >= settled) continue;
      if (sessions.hidden) {
        plan.leftOut.push(date);
        continue;
      }
      visits = 0;
    }
    const presses =
      whatsappClicks.days.get(date) ??
      (firstPress !== null && date >= firstPress ? missing(whatsappClicks) : null);
    const ai = aiSessions.days.get(date) ?? missing(aiSessions);
    const aiPresses =
      presses === null ? null : (aiWhatsappClicks.days.get(date) ?? missing(aiWhatsappClicks));
    // Google estimates visits, so a part can come out above the whole: then the part is not known.
    const partKnown =
      ai !== null && ai <= visits && (presses === null || (aiPresses !== null && aiPresses <= presses));
    const day: TrafficDay = {
      date,
      sessions: visits,
      whatsappClicks: presses,
      aiSessions: partKnown ? ai : null,
      aiWhatsappClicks: partKnown ? aiPresses : null,
    };
    const old = before.get(date);
    if (!old || !same(old, day)) plan.changed.push(day);
  }
  return plan;
}
