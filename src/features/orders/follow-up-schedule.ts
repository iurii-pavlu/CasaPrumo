/**
 * When a follow-up of a sent quote falls due (B-18, docs/BACKEND.md §4.3):
 * +24 h (`retorno_24h`) and +72 h (`ultimo_72h`) after the quote went out,
 * moved forward to the next moment inside the working hours of a day that is
 * not closed for a holiday (C-02, `src/lib/working-time.ts`).
 */
import type { FollowUpKind } from "@/demo/leads";
import { nextDayOpening, nextWorkingInstant, type WorkCalendar } from "@/lib/working-time";
import { localDateOf } from "@/lib/dates";

export const FOLLOW_UP_HOURS: Readonly<Record<FollowUpKind, number>> = { retorno_24h: 24, ultimo_72h: 72 };

const dueAt = (sentAt: Date, kind: FollowUpKind, calendar: WorkCalendar) =>
  nextWorkingInstant(new Date(sentAt.getTime() + FOLLOW_UP_HOURS[kind] * 3_600_000), calendar);

/**
 * When the follow-up `kind` of a quote sent at `sentAt` falls due. A holiday can push the first
 * reminder onto the day of the last one (sent on Friday before a Monday holiday: both on
 * Tuesday); the last then waits for the next open day, so the client never gets both at once.
 */
export function followUpDueAt(sentAt: Date, kind: FollowUpKind, calendar: WorkCalendar): Date {
  const due = dueAt(sentAt, kind, calendar);
  if (kind === "retorno_24h") return due;
  const first = dueAt(sentAt, "retorno_24h", calendar);
  if (localDateOf(first) !== localDateOf(due)) return due;
  const week = { hours: calendar.hours, closed: new Set<string>() };
  const movedByHoliday =
    first.getTime() !== dueAt(sentAt, "retorno_24h", week).getTime() ||
    due.getTime() !== dueAt(sentAt, kind, week).getTime();
  return movedByHoliday ? nextDayOpening(due, calendar) : due;
}
