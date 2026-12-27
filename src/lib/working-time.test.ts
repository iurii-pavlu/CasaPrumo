import { describe, expect, it } from "vitest";
import {
  deadlineSkippingClosedDays,
  DEFAULT_WORKING_HOURS,
  nextDayOpening,
  nextWorkingInstant,
  parseWorkingHours,
  workingMinutesBetween,
  type WorkCalendar,
} from "./working-time";

// São Paulo time is UTC−3: "2026-12-21T10:00:00-03:00" is a Monday at 10:00.
const sp = (local: string) => new Date(`${local}-03:00`);
const calendar = (...closed: string[]): WorkCalendar => ({
  hours: DEFAULT_WORKING_HOURS,
  closed: new Set(closed),
});

describe("working time (B-18, C-02)", () => {
  it("keeps a time inside the working hours and moves one outside to the next opening", () => {
    const c = calendar();
    expect(nextWorkingInstant(sp("2026-12-21T10:00:00"), c)).toEqual(sp("2026-12-21T10:00:00"));
    // Before opening: the same day at 08:00.
    expect(nextWorkingInstant(sp("2026-12-21T06:30:00"), c)).toEqual(sp("2026-12-21T08:00:00"));
    // At closing time: the next day at 08:00.
    expect(nextWorkingInstant(sp("2026-12-21T18:00:00"), c)).toEqual(sp("2026-12-22T08:00:00"));
    // Saturday after 12:00 and Sunday: Monday at 08:00.
    expect(nextWorkingInstant(sp("2026-12-26T12:30:00"), c)).toEqual(sp("2026-12-28T08:00:00"));
    expect(nextWorkingInstant(sp("2026-12-27T09:00:00"), c)).toEqual(sp("2026-12-28T08:00:00"));
    // Late evening in São Paulo is already the next day in UTC.
    expect(nextWorkingInstant(sp("2026-12-25T22:00:00"), c)).toEqual(sp("2026-12-26T08:00:00"));
  });

  it("skips a holiday, also when it follows a weekend", () => {
    // Tuesday 7 September 2027.
    expect(nextWorkingInstant(sp("2027-09-07T10:00:00"), calendar("2027-09-07"))).toEqual(
      sp("2027-09-08T08:00:00"),
    );
    // Saturday afternoon before Monday 15 November 2027: Tuesday.
    expect(nextWorkingInstant(sp("2027-11-13T15:00:00"), calendar("2027-11-15"))).toEqual(
      sp("2027-11-16T08:00:00"),
    );
    expect(nextDayOpening(sp("2027-11-12T09:00:00"), calendar("2027-11-13", "2027-11-15"))).toEqual(
      sp("2027-11-16T08:00:00"),
    );
  });

  it("does not count closed days in a deadline", () => {
    const c = calendar("2027-09-07");
    // Wednesday to Thursday: 24 hours around the clock.
    expect(deadlineSkippingClosedDays(sp("2027-09-01T19:30:00"), 24, c)).toEqual(sp("2027-09-02T19:30:00"));
    // Saturday 10:00: Sunday is not counted.
    expect(deadlineSkippingClosedDays(sp("2027-08-28T10:00:00"), 24, c)).toEqual(sp("2027-08-30T10:00:00"));
    // Monday 16:00 before the holiday: Wednesday 16:00; 72 h: Friday 16:00.
    expect(deadlineSkippingClosedDays(sp("2027-09-06T16:00:00"), 24, c)).toEqual(sp("2027-09-08T16:00:00"));
    expect(deadlineSkippingClosedDays(sp("2027-09-06T16:00:00"), 72, c)).toEqual(sp("2027-09-10T16:00:00"));
    // Opened on the closed day itself: counts from the next opening.
    expect(deadlineSkippingClosedDays(sp("2027-09-07T12:00:00"), 24, c)).toEqual(sp("2027-09-09T08:00:00"));
    // Ends exactly at midnight before a closed day.
    expect(deadlineSkippingClosedDays(sp("2027-09-06T20:00:00"), 4, c)).toEqual(sp("2027-09-07T00:00:00"));
  });

  it("counts working minutes only", () => {
    const c = calendar("2027-09-07");
    expect(workingMinutesBetween(sp("2027-09-06T10:00:00"), sp("2027-09-06T10:25:00"), c)).toBe(25);
    // Monday 17:50 to Wednesday 08:05 over the holiday: 10 + 5.
    expect(workingMinutesBetween(sp("2027-09-06T17:50:00"), sp("2027-09-08T08:05:00"), c)).toBe(15);
    // The whole closed day counts nothing.
    expect(workingMinutesBetween(sp("2027-09-07T09:00:00"), sp("2027-09-07T17:00:00"), c)).toBe(0);
    expect(workingMinutesBetween(sp("2027-09-06T11:00:00"), sp("2027-09-06T10:00:00"), c)).toBe(0);
  });

  it("reads stored working hours and refuses a bad value", () => {
    expect(parseWorkingHours(DEFAULT_WORKING_HOURS)).toEqual(DEFAULT_WORKING_HOURS);
    expect(parseWorkingHours({ ...DEFAULT_WORKING_HOURS, mon: { from: "18:00", to: "08:00" } })).toBeNull();
    expect(parseWorkingHours({ ...DEFAULT_WORKING_HOURS, mon: { from: "8:00", to: "18:00" } })).toBeNull();
    expect(parseWorkingHours({ ...DEFAULT_WORKING_HOURS, holiday: null })).toBeNull();
    const closed = Object.fromEntries(Object.keys(DEFAULT_WORKING_HOURS).map((d) => [d, null]));
    expect(parseWorkingHours(closed)).toBeNull();
    expect(parseWorkingHours([])).toBeNull();
  });
});
