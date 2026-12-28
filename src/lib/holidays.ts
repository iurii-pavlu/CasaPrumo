/**
 * The holiday list (C-02, docs/HOLIDAYS.md names the source of every date): the official days of
 * 2027 kept here, and the owner's changes to them kept in the versioned setting
 * `company.holidays`: official days on which the company works, and days the owner closed himself.
 * Pure, shared by the Settings screen and the server.
 */
import { z } from "zod";
import type { LocalizedText } from "@/demo/types";

/** `settings.key` of the owner's changes to the list. */
export const HOLIDAYS_KEY = "company.holidays";

/** Brazil, Santa Catarina, or the slug of a city. */
export type OfficialScope = "BR" | "SC" | "blumenau" | "balneario-camboriu";

export interface OfficialHoliday {
  date: string;
  scope: OfficialScope;
  name: LocalizedText;
  /** The city's own decree for the year was not found: the owner checks the day. */
  unconfirmed?: true;
}

const day = (
  date: string,
  scope: OfficialScope,
  ru: string,
  pt: string,
  unconfirmed?: true,
): OfficialHoliday => ({ date, scope, name: { ru, "pt-BR": pt }, ...(unconfirmed && { unconfirmed }) });

/** Checked on 27/12/2026. Add the next year's days here every December (docs/HOLIDAYS.md). */
export const officialHolidays: readonly OfficialHoliday[] = [
  day("2027-01-01", "BR", "Новый год", "Confraternização Universal"),
  day("2027-02-09", "balneario-camboriu", "Карнавал, вторник", "Carnaval, terça-feira", true),
  day("2027-03-26", "BR", "Страстная пятница", "Paixão de Cristo"),
  day("2027-04-21", "BR", "День Тирадентиса", "Tiradentes"),
  day("2027-05-01", "BR", "День труда", "Dia do Trabalho"),
  day("2027-05-27", "blumenau", "Корпус-Кристи", "Corpus Christi"),
  day("2027-05-27", "balneario-camboriu", "Корпус-Кристи", "Corpus Christi"),
  day("2027-07-20", "balneario-camboriu", "День города", "Aniversário da cidade"),
  // State law moves both state days to the next Sunday when they fall on a weekday.
  day("2027-08-15", "SC", "День штата Санта-Катарина", "Dia do Estado de Santa Catarina"),
  day("2027-09-02", "blumenau", "День города", "Aniversário da cidade"),
  day("2027-09-07", "BR", "День независимости", "Independência do Brasil"),
  day("2027-10-12", "BR", "Богоматерь Апаресида", "Nossa Senhora Aparecida"),
  day("2027-11-02", "BR", "День поминовения", "Finados"),
  day("2027-11-15", "BR", "Провозглашение Республики", "Proclamação da República"),
  day("2027-11-20", "BR", "День чёрного самосознания", "Dia da Consciência Negra"),
  day("2027-11-28", "SC", "День святой Екатерины", "Dia de Santa Catarina de Alexandria"),
  day("2027-12-25", "BR", "Рождество", "Natal"),
];

export const HOLIDAY_NAME_MAX = 60;
export const ADDED_DAYS_MAX = 100;

/** A day the owner closed: everywhere (`all`) or in one city. */
const addedDay = z
  .object({
    date: z.iso.date(),
    scope: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    name: z.string().trim().min(1).max(HOLIDAY_NAME_MAX),
  })
  .strict();
export type AddedDay = z.infer<typeof addedDay>;

/** What `company.holidays` holds. */
export const holidaySettingsValue = z
  .object({
    /** Ids of official days on which the company works; an id no longer listed is ignored. */
    working: z.array(z.string().max(80)).max(500),
    added: z.array(addedDay).max(ADDED_DAYS_MAX),
  })
  .strict();
export type HolidaySettings = z.infer<typeof holidaySettingsValue>;

export const noHolidayChanges: HolidaySettings = { working: [], added: [] };

/** A day of the list is named by its date and scope: "2027-09-02:blumenau". */
export const holidayId = (h: { date: string; scope: string }) => `${h.date}:${h.scope}`;

export interface ListedHoliday {
  id: string;
  date: string;
  /** `BR`, `SC`, `all` or a city slug. */
  scope: string;
  name: LocalizedText;
  official: boolean;
  /** The owner works on this official day. */
  working: boolean;
  unconfirmed: boolean;
}

/** The official days and the owner's own, by date. */
export function listedHolidays(settings: HolidaySettings): ListedHoliday[] {
  const working = new Set(settings.working);
  return [
    ...officialHolidays.map((h) => ({
      id: holidayId(h),
      date: h.date,
      scope: h.scope,
      name: h.name,
      official: true,
      working: working.has(holidayId(h)),
      unconfirmed: h.unconfirmed === true,
    })),
    ...settings.added.map((h) => ({
      id: holidayId(h),
      date: h.date,
      scope: h.scope,
      name: { ru: h.name, "pt-BR": h.name },
      official: false,
      working: false,
      unconfirmed: false,
    })),
  ].sort((a, b) => a.id.localeCompare(b.id));
}

const coversCity = (scope: string, city: string | null) =>
  scope === "BR" || scope === "SC" || scope === "all" || scope === city;

/** The dates closed for holidays in `city` (a slug); without a city, those closed everywhere. */
export function closedDates(settings: HolidaySettings, city: string | null): ReadonlySet<string> {
  return new Set(
    listedHolidays(settings)
      .filter((h) => !h.working && coversCity(h.scope, city))
      .map((h) => h.date),
  );
}

/** The year whose official days are missing from the list (asked from November on), or null. */
export function missingHolidayYear(today: string): number | null {
  const last = Math.max(...officialHolidays.map((h) => Number(h.date.slice(0, 4))));
  const year = Number(today.slice(0, 4)) + (Number(today.slice(5, 7)) >= 11 ? 1 : 0);
  return year > last ? year : null;
}

export type HolidayChange =
  | { type: "work"; id: string; working: boolean }
  | { type: "add"; date: string; scope: string; name: string }
  | { type: "remove"; id: string };

export type HolidayChangeError =
  "date" | "past" | "name" | "scope" | "exists" | "full" | "missing" | "unchanged";

export type HolidayChangeResult =
  { ok: true; settings: HolidaySettings; day: ListedHoliday } | { ok: false; error: HolidayChangeError };

/** Applies one change of the owner's to the stored settings. `cities`: the slugs a day may name. */
export function applyHolidayChange(
  settings: HolidaySettings,
  change: HolidayChange,
  today: string,
  cities: readonly string[],
): HolidayChangeResult {
  const fail = (error: HolidayChangeError): HolidayChangeResult => ({ ok: false, error });
  const listed = listedHolidays(settings);
  if (change.type === "add") {
    const name = change.name.trim().replace(/\s+/g, " ");
    if (!z.iso.date().safeParse(change.date).success) return fail("date");
    if (change.date < today) return fail("past");
    if (Number(change.date.slice(0, 4)) > Number(today.slice(0, 4)) + 2) return fail("date");
    if (name.length === 0 || name.length > HOLIDAY_NAME_MAX) return fail("name");
    if (change.scope !== "all" && !cities.includes(change.scope)) return fail("scope");
    // Already on the list for the same place, also when marked as a working day: that mark is changed instead.
    const city = change.scope === "all" ? null : change.scope;
    if (listed.some((h) => h.date === change.date && coversCity(h.scope, city))) return fail("exists");
    if (settings.added.length >= ADDED_DAYS_MAX) return fail("full");
    const added = { date: change.date, scope: change.scope, name };
    const next = { ...settings, added: [...settings.added, added] };
    return { ok: true, settings: next, day: listedHolidays(next).find((h) => h.id === holidayId(added))! };
  }
  const found = listed.find((h) => h.id === change.id && h.official === (change.type === "work"));
  if (!found) return fail("missing");
  if (change.type === "remove")
    return {
      ok: true,
      settings: { ...settings, added: settings.added.filter((h) => holidayId(h) !== change.id) },
      day: found,
    };
  if (found.working === change.working) return fail("unchanged");
  return {
    ok: true,
    settings: {
      ...settings,
      working: change.working
        ? [...settings.working, change.id]
        : settings.working.filter((id) => id !== change.id),
    },
    day: { ...found, working: change.working },
  };
}
