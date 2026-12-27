import { describe, expect, it } from "vitest";
import {
  applyHolidayChange,
  closedDates,
  holidaySettingsValue,
  listedHolidays,
  missingHolidayYear,
  noHolidayChanges,
  officialHolidays,
  type HolidayChange,
  type HolidaySettings,
} from "./holidays";

const cities = ["blumenau", "balneario-camboriu"];
const apply = (settings: HolidaySettings, change: HolidayChange, today = "2027-01-04") =>
  applyHolidayChange(settings, change, today, cities);
const saved = (settings: HolidaySettings, change: HolidayChange) => {
  const result = apply(settings, change);
  if (!result.ok) throw new Error(result.error);
  return result.settings;
};
const refused = (settings: HolidaySettings, change: HolidayChange) => {
  const result = apply(settings, change);
  return result.ok ? null : result.error;
};

/** Easter Sunday by the anonymous Gregorian algorithm. */
function easter(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return new Date(Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1));
}

describe("holidays (C-02)", () => {
  it("lists 2027 with the movable days counted from Easter and the state days on Sundays", () => {
    const fromEaster = (days: number) =>
      new Date(easter(2027).getTime() + days * 86_400_000).toISOString().slice(0, 10);
    const dates = (scope: string) => officialHolidays.filter((h) => h.scope === scope).map((h) => h.date);
    expect(dates("BR")).toHaveLength(10);
    expect(dates("BR")).toContain(fromEaster(-2));
    expect(dates("blumenau")).toEqual([fromEaster(60), "2027-09-02"]);
    expect(dates("balneario-camboriu")).toEqual([fromEaster(-47), fromEaster(60), "2027-07-20"]);
    // 11 August and 25 November 2027 are weekdays: moved to the next Sunday by the state law.
    for (const date of dates("SC")) expect(new Date(`${date}T12:00:00Z`).getUTCDay()).toBe(0);
    expect(new Set(listedHolidays(noHolidayChanges).map((h) => h.id)).size).toBe(officialHolidays.length);
  });

  it("closes a municipal day only in its city", () => {
    expect(closedDates(noHolidayChanges, "blumenau").has("2027-09-02")).toBe(true);
    expect(closedDates(noHolidayChanges, "balneario-camboriu").has("2027-09-02")).toBe(false);
    expect(closedDates(noHolidayChanges, null).has("2027-09-02")).toBe(false);
    expect(closedDates(noHolidayChanges, null).has("2027-09-07")).toBe(true);
  });

  it("opens an official day and closes it again", () => {
    const open = saved(noHolidayChanges, { type: "work", id: "2027-09-07:BR", working: true });
    expect(closedDates(open, "blumenau").has("2027-09-07")).toBe(false);
    expect(refused(open, { type: "work", id: "2027-09-07:BR", working: true })).toBe("unchanged");
    expect(saved(open, { type: "work", id: "2027-09-07:BR", working: false })).toEqual(noHolidayChanges);
    expect(refused(noHolidayChanges, { type: "work", id: "2027-09-08:BR", working: true })).toBe("missing");
    // An official day cannot be removed, only worked on.
    expect(refused(noHolidayChanges, { type: "remove", id: "2027-09-07:BR" })).toBe("missing");
  });

  it("adds and removes the owner's own day", () => {
    const own = saved(noHolidayChanges, {
      type: "add",
      date: "2027-02-08",
      scope: "all",
      name: "  Férias  2 ",
    });
    expect(own.added).toEqual([{ date: "2027-02-08", scope: "all", name: "Férias 2" }]);
    expect(holidaySettingsValue.safeParse(own).success).toBe(true);
    expect(closedDates(own, "blumenau").has("2027-02-08")).toBe(true);
    expect(saved(own, { type: "remove", id: "2027-02-08:all" })).toEqual(noHolidayChanges);
  });

  it("refuses a day that is past, wrong, unnamed, of an unknown city or already listed", () => {
    const add = (patch: Partial<Extract<HolidayChange, { type: "add" }>>) =>
      refused(noHolidayChanges, { type: "add", date: "2027-02-08", scope: "all", name: "Férias", ...patch });
    expect(add({})).toBeNull();
    expect(add({ date: "2027-01-03" })).toBe("past");
    expect(add({ date: "2027-02-30" })).toBe("date");
    expect(add({ date: "" })).toBe("date");
    expect(add({ date: "2031-02-08" })).toBe("date");
    expect(add({ name: "   " })).toBe("name");
    expect(add({ name: "x".repeat(61) })).toBe("name");
    expect(add({ scope: "sao-paulo" })).toBe("scope");
    expect(add({ date: "2027-09-07" })).toBe("exists");
    expect(add({ date: "2027-09-02", scope: "blumenau" })).toBe("exists");
    // Blumenau's day may be closed in the other city, or everywhere.
    expect(add({ date: "2027-09-02", scope: "balneario-camboriu" })).toBeNull();
    expect(add({ date: "2027-09-02" })).toBeNull();
  });

  it("asks for the next year's list from November", () => {
    expect(missingHolidayYear("2026-12-27")).toBeNull();
    expect(missingHolidayYear("2027-10-31")).toBeNull();
    expect(missingHolidayYear("2027-11-01")).toBe(2028);
    expect(missingHolidayYear("2028-03-01")).toBe(2028);
  });
});
