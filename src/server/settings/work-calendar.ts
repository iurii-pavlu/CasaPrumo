/**
 * Settings → «Компания» → «Рабочие часы» and «Праздники» on the server (C-02): the versioned
 * settings `company.workingHours` and `company.holidays` (docs/BACKEND.md §4.3).
 *
 * A save never edits a row: it adds the next `version`, in force from now, so follow-ups already
 * planned and cases already open keep their times. Only an active owner saves (the route gate
 * checks the role first, this service the person again, the database a third time, migrations 0034
 * and 0035), with one journal entry in the same transaction.
 */
import { eq, sql } from "drizzle-orm";
import { settings, users } from "@/db/schema";
import { travelCities } from "@/features/settings/company-logic";
import { diffHours, type HoursChange, type WorkCalendarData } from "@/features/settings/work-calendar-logic";
import {
  applyHolidayChange,
  HOLIDAYS_KEY,
  noHolidayChanges,
  type HolidayChange,
  type HolidayChangeError,
  type HolidaySettings,
  type ListedHoliday,
} from "@/lib/holidays";
import { formatDate, localDateOf } from "@/lib/dates";
import {
  DEFAULT_WORKING_HOURS,
  parseWorkingHours,
  WORKING_HOURS_KEY,
  type DayHours,
  type Weekday,
  type WorkingHours,
} from "@/lib/working-time";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit";
import { loadHolidaySettings, loadWorkingHours, WorkCalendarError } from "@/server/calendar";
import { CompanySettingsError } from "./company";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The change to the holiday list was refused; nothing was written. */
export class HolidayChangeRefused extends Error {
  readonly reason: HolidayChangeError;
  constructor(reason: HolidayChangeError) {
    super(`The holiday list was not changed: ${reason}`);
    this.name = "HolidayChangeRefused";
    this.reason = reason;
  }
}

/** The stored value, or null when it no longer parses (the next save replaces it). */
async function orNull<T>(load: Promise<T>): Promise<T | null> {
  try {
    return await load;
  } catch (error) {
    if (error instanceof WorkCalendarError) return null;
    throw error;
  }
}

/** What the two cards show; a stored row that does not parse shows the defaults, to be saved again. */
export async function loadWorkCalendarData(db: DbExecutor, at: Date): Promise<WorkCalendarData> {
  return {
    hours: (await orNull(loadWorkingHours(db, at))) ?? DEFAULT_WORKING_HOURS,
    holidays: (await orNull(loadHolidaySettings(db, at))) ?? noHolidayChanges,
    today: localDateOf(at),
  };
}

/** The active owner, their row scope on `tx`, and the lock of the company settings. */
async function beginOwnerSave(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new CompanySettingsError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new CompanySettingsError("FORBIDDEN", "Only the active owner edits the work calendar");
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
  // The same lock as the other company settings: two saves at once would take the same version.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:settings:company'))`);
}

async function insertVersion(
  tx: DbExecutor,
  key: string,
  value: WorkingHours | HolidaySettings,
  actorId: string,
  at: Date,
): Promise<void> {
  const [row] = await tx
    .select({ max: sql<number>`coalesce(max(${settings.version}), 0)::int` })
    .from(settings)
    .where(eq(settings.key, key));
  await tx
    .insert(settings)
    .values({ key, value, version: (row?.max ?? 0) + 1, effectiveFrom: at, createdBy: actorId });
}

const dayRu: Record<Weekday, string> = {
  mon: "понедельник",
  tue: "вторник",
  wed: "среда",
  thu: "четверг",
  fri: "пятница",
  sat: "суббота",
  sun: "воскресенье",
};
const hoursRu = (h: DayHours) => (h ? `${h.from}–${h.to}` : "выходной");

/**
 * Saves the weekly hours in force from `at`, inside the caller's `withAudit` transaction. Refuses
 * a person who is not the active owner (`FORBIDDEN`), hours that do not parse (`INVALID`) and a
 * save that changes nothing (`UNCHANGED`).
 */
export async function saveWorkingHours(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  next: WorkingHours,
  at: Date = new Date(),
): Promise<HoursChange[]> {
  await beginOwnerSave(tx, actorId);
  const value = parseWorkingHours(next);
  if (!value) throw new CompanySettingsError("INVALID", "The working hours do not pass their checks");
  const stored = await orNull(loadWorkingHours(tx, at));
  const before = stored ?? DEFAULT_WORKING_HOURS;
  const changes = diffHours(before, value);
  if (stored && changes.length === 0) throw new CompanySettingsError("UNCHANGED", "Nothing changed");
  await insertVersion(tx, WORKING_HOURS_KEY, value, actorId, at);
  audit.record({
    section: "settings",
    action: "update",
    entityType: "setting",
    entityId: WORKING_HOURS_KEY,
    summaryRu: changes.length
      ? `Рабочие часы изменены: ${changes.map((c) => `${dayRu[c.day]}: ${hoursRu(c.from)} → ${hoursRu(c.to)}`).join("; ")}`
      : "Рабочие часы записаны заново: прежняя запись не читалась",
    diff: { before, after: value },
  });
  return changes;
}

const scopeRu: Record<string, string> = {
  BR: "вся Бразилия",
  SC: "Санта-Катарина",
  all: "все города",
  blumenau: "Блуменау",
  "balneario-camboriu": "Балнеариу-Камбориу",
};

function changeRu(change: HolidayChange, day: ListedHoliday): string {
  const label = `${formatDate(day.date)} «${day.name.ru}» (${scopeRu[day.scope] ?? day.scope})`;
  if (change.type === "add") return `Добавлен выходной ${label}`;
  if (change.type === "remove") return `Убран выходной ${label}`;
  return change.working ? `Праздник ${label}: работаем в этот день` : `Праздник ${label}: снова выходной`;
}

/**
 * One change of the holiday list, in force from `at`: «работаем в этот день» on or off for an
 * official day, a day of the owner's added or removed. Refuses with `HolidayChangeRefused`.
 */
export async function changeHolidays(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  change: HolidayChange,
  at: Date = new Date(),
): Promise<HolidaySettings> {
  await beginOwnerSave(tx, actorId);
  const before = (await orNull(loadHolidaySettings(tx, at))) ?? noHolidayChanges;
  const result = applyHolidayChange(before, change, localDateOf(at), travelCities);
  if (!result.ok) throw new HolidayChangeRefused(result.error);
  await insertVersion(tx, HOLIDAYS_KEY, result.settings, actorId, at);
  audit.record({
    section: "settings",
    action: "update",
    entityType: "setting",
    entityId: HOLIDAYS_KEY,
    summaryRu: changeRu(change, result.day),
    diff: { before, after: result.settings },
  });
  return result.settings;
}
