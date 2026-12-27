/**
 * Settings → «Компания» → «Рабочие часы» and «Праздники» (C-02): the form of the weekly hours and
 * what the two cards are given. Pure, shared by the screen and the server.
 */
import type { HolidaySettings } from "@/lib/holidays";
import {
  isClockTime,
  parseWorkingHours,
  weekdays,
  type DayHours,
  type Weekday,
  type WorkingHours,
} from "@/lib/working-time";

/** What the cards show with the database. */
export interface WorkCalendarData {
  hours: WorkingHours;
  holidays: HolidaySettings;
  /** The São Paulo day, so that the server and the browser cut the list at the same date. */
  today: string;
}

export type HoursDraft = Record<Weekday, { open: boolean; from: string; to: string }>;
export type HoursErrors = Partial<Record<Weekday | "week", "time" | "order" | "closed">>;

/** A closed day keeps the usual times in its fields, ready when it is opened. */
export function hoursDraftFrom(hours: WorkingHours): HoursDraft {
  return Object.fromEntries(
    weekdays.map((d) => {
      const h = hours[d];
      return [d, { open: h !== null, from: h?.from ?? "08:00", to: h?.to ?? "12:00" }];
    }),
  ) as HoursDraft;
}

export function parseHoursDraft(
  draft: HoursDraft,
): { ok: true; value: WorkingHours } | { ok: false; errors: HoursErrors } {
  const errors: HoursErrors = {};
  const value: Partial<Record<Weekday, DayHours>> = {};
  for (const d of weekdays) {
    const { open, from, to } = draft[d];
    if (!open) value[d] = null;
    else if (!isClockTime(from) || !isClockTime(to)) errors[d] = "time";
    // "HH:MM" compares as text.
    else if (from >= to) errors[d] = "order";
    else value[d] = { from, to };
  }
  if (weekdays.every((d) => !draft[d].open)) errors.week = "closed";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const parsed = parseWorkingHours(value);
  return parsed ? { ok: true, value: parsed } : { ok: false, errors: { week: "closed" } };
}

export interface HoursChange {
  day: Weekday;
  from: DayHours;
  to: DayHours;
}

export function diffHours(before: WorkingHours, after: WorkingHours): HoursChange[] {
  return weekdays
    .filter((d) => before[d]?.from !== after[d]?.from || before[d]?.to !== after[d]?.to)
    .map((d) => ({ day: d, from: before[d], to: after[d] }));
}
