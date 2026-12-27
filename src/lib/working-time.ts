/**
 * Working time (C-02, docs/BACKEND.md §4.3): the weekly hours of `company.workingHours` and the
 * closed dates of the holiday list (`src/lib/holidays.ts`), and the three things counted with
 * them: the next working moment (follow-ups), a deadline that skips closed days (case answer
 * times) and the working minutes between two moments (first reply). Pure. Times are São Paulo's
 * (UTC−3 all year: Brazil keeps no summer time since 2019).
 */
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type DayHours = { from: string; to: string } | null;
export type WorkingHours = Readonly<Record<Weekday, DayHours>>;

/** The week as shown: Monday first. */
export const weekdays: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export const WORKING_HOURS_KEY = "company.workingHours";

export const DEFAULT_WORKING_HOURS: WorkingHours = {
  mon: { from: "08:00", to: "18:00" },
  tue: { from: "08:00", to: "18:00" },
  wed: { from: "08:00", to: "18:00" },
  thu: { from: "08:00", to: "18:00" },
  fri: { from: "08:00", to: "18:00" },
  sat: { from: "08:00", to: "12:00" },
  sun: null,
};

/** The weekly hours and the closed dates ("2027-09-07") that count in one city. */
export interface WorkCalendar {
  hours: WorkingHours;
  closed: ReadonlySet<string>;
}

const BY_UTC_DAY: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const OFFSET_MS = 3 * 3_600_000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** No calendar the settings allow is closed this many days in a row. */
const MAX_DAYS = 400;

export const isClockTime = (value: string) => HHMM.test(value);
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** A stored value as working hours, or null when it does not parse (every day, "HH:MM", from < to, one open day at least). */
export function parseWorkingHours(value: unknown): WorkingHours | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = value as Record<string, unknown>;
  if (Object.keys(entries).length !== weekdays.length) return null;
  const result: Partial<Record<Weekday, DayHours>> = {};
  for (const day of weekdays) {
    if (!(day in entries)) return null;
    const v = entries[day];
    if (v === null) {
      result[day] = null;
      continue;
    }
    if (typeof v !== "object" || Array.isArray(v)) return null;
    const { from, to, ...rest } = v as Record<string, unknown>;
    if (Object.keys(rest).length > 0 || typeof from !== "string" || typeof to !== "string") return null;
    if (!HHMM.test(from) || !HHMM.test(to) || minutesOf(from) >= minutesOf(to)) return null;
    result[day] = { from, to };
  }
  if (weekdays.every((d) => result[d] === null)) return null;
  return result as WorkingHours;
}

/** Midnight in São Paulo of the day `at` falls on, as an instant in milliseconds. */
const dayStartOf = (at: number) => Math.floor((at - OFFSET_MS) / DAY_MS) * DAY_MS + OFFSET_MS;

/** The working window of the São Paulo day that starts at `dayStart`, or null when it is closed. */
function windowOf(dayStart: number, calendar: WorkCalendar): { from: number; to: number } | null {
  const local = new Date(dayStart - OFFSET_MS);
  const hours = calendar.hours[BY_UTC_DAY[local.getUTCDay()]!];
  if (!hours || calendar.closed.has(local.toISOString().slice(0, 10))) return null;
  return {
    from: dayStart + minutesOf(hours.from) * MINUTE_MS,
    to: dayStart + minutesOf(hours.to) * MINUTE_MS,
  };
}

/** The first instant at or after `at` inside the working hours of an open day. */
export function nextWorkingInstant(at: Date, calendar: WorkCalendar): Date {
  const time = at.getTime();
  const first = dayStartOf(time);
  for (let i = 0; i < MAX_DAYS; i += 1) {
    const window = windowOf(first + i * DAY_MS, calendar);
    if (!window || time >= window.to) continue;
    return time >= window.from ? at : new Date(window.from);
  }
  throw new Error("The work calendar has no open day");
}

/** The opening of the first open day after the São Paulo day of `at`. */
export function nextDayOpening(at: Date, calendar: WorkCalendar): Date {
  return nextWorkingInstant(new Date(dayStartOf(at.getTime()) + DAY_MS), calendar);
}

/**
 * `hours` after `at`, a closed day not counted at all: 24 h from Saturday 10:00 is Monday 10:00
 * when Sunday is closed. A start on a closed day counts from the next opening. The hours of an
 * open day count around the clock, as before C-02.
 */
export function deadlineSkippingClosedDays(at: Date, hours: number, calendar: WorkCalendar): Date {
  const startsOpen = windowOf(dayStartOf(at.getTime()), calendar) !== null;
  let time = startsOpen ? at.getTime() : nextWorkingInstant(at, calendar).getTime();
  let left = hours * 3_600_000;
  for (;;) {
    const nextDay = dayStartOf(time) + DAY_MS;
    if (left <= nextDay - time) return new Date(time + left);
    left -= nextDay - time;
    // Midnight of the next open day (a closed day in between is not counted).
    time = dayStartOf(nextWorkingInstant(new Date(nextDay), calendar).getTime());
  }
}

/** Whole working minutes from `from` to `to`; 0 when `to` is not later. */
export function workingMinutesBetween(from: Date, to: Date, calendar: WorkCalendar): number {
  let total = 0;
  for (let day = dayStartOf(from.getTime()); day < to.getTime(); day += DAY_MS) {
    const window = windowOf(day, calendar);
    if (window)
      total += Math.max(0, Math.min(window.to, to.getTime()) - Math.max(window.from, from.getTime()));
  }
  return Math.floor(total / MINUTE_MS);
}
