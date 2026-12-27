/**
 * The work calendar on the server (C-02): the weekly hours (`company.workingHours`) and the
 * holiday list with the owner's changes (`company.holidays`) in force at a moment. Read by the
 * follow-ups (§4.3) and the case answer times (§4.11); a stored value that does not parse stops
 * the step instead of falling back quietly. The save is `src/server/settings/work-calendar.ts`.
 */
import { closedDates, HOLIDAYS_KEY, holidaySettingsValue, noHolidayChanges } from "@/lib/holidays";
import type { HolidaySettings } from "@/lib/holidays";
import {
  DEFAULT_WORKING_HOURS,
  parseWorkingHours,
  WORKING_HOURS_KEY,
  type WorkCalendar,
  type WorkingHours,
} from "@/lib/working-time";
import type { DbExecutor } from "@/server/audit/types";
import { settingAt } from "@/server/quotes/rules";

/** A stored calendar setting does not parse. */
export class WorkCalendarError extends Error {
  readonly key: string;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(key: string) {
    super(`Setting "${key}" is not valid`);
    this.name = "WorkCalendarError";
    this.key = key;
  }
}

/** The working hours in force at `at`: the setting, or the default when none is stored. */
export async function loadWorkingHours(db: DbExecutor, at: Date): Promise<WorkingHours> {
  const value = await settingAt(db, WORKING_HOURS_KEY, at);
  if (value === undefined) return DEFAULT_WORKING_HOURS;
  const hours = parseWorkingHours(value);
  if (!hours) throw new WorkCalendarError(WORKING_HOURS_KEY);
  return hours;
}

/** The owner's changes to the holiday list in force at `at`; none until one is saved. */
export async function loadHolidaySettings(db: DbExecutor, at: Date): Promise<HolidaySettings> {
  const value = await settingAt(db, HOLIDAYS_KEY, at);
  if (value === undefined) return noHolidayChanges;
  const parsed = holidaySettingsValue.safeParse(value);
  if (!parsed.success) throw new WorkCalendarError(HOLIDAYS_KEY);
  return parsed.data;
}

/** The calendar of `city` (a slug; null: only the days closed everywhere) in force at `at`. */
export async function loadWorkCalendar(db: DbExecutor, city: string | null, at: Date): Promise<WorkCalendar> {
  const hours = await loadWorkingHours(db, at);
  return { hours, closed: closedDates(await loadHolidaySettings(db, at), city) };
}
