import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKING_HOURS,
  followUpDueAt,
  nextWorkingInstant,
  parseWorkingHours,
} from "./follow-up-schedule";

// São Paulo time is UTC−3: "2026-12-21T10:00:00-03:00" is a Monday at 10:00.
const sp = (local: string) => new Date(`${local}-03:00`);

describe("follow-up schedule (B-18)", () => {
  it("keeps a time inside the working hours and moves one outside to the next opening", () => {
    const h = DEFAULT_WORKING_HOURS;
    expect(nextWorkingInstant(sp("2026-12-21T10:00:00"), h)).toEqual(sp("2026-12-21T10:00:00"));
    // Before opening: the same day at 08:00.
    expect(nextWorkingInstant(sp("2026-12-21T06:30:00"), h)).toEqual(sp("2026-12-21T08:00:00"));
    // At closing time: the next day at 08:00.
    expect(nextWorkingInstant(sp("2026-12-21T18:00:00"), h)).toEqual(sp("2026-12-22T08:00:00"));
    // Saturday after 12:00 and Sunday: Monday at 08:00.
    expect(nextWorkingInstant(sp("2026-12-26T12:30:00"), h)).toEqual(sp("2026-12-28T08:00:00"));
    expect(nextWorkingInstant(sp("2026-12-27T09:00:00"), h)).toEqual(sp("2026-12-28T08:00:00"));
    // Late evening in São Paulo is already the next day in UTC.
    expect(nextWorkingInstant(sp("2026-12-25T22:00:00"), h)).toEqual(sp("2026-12-26T08:00:00"));
  });

  it("puts +24 h and +72 h into the working hours", () => {
    const sent = sp("2026-12-24T16:00:00"); // Thursday
    expect(followUpDueAt(sent, "retorno_24h", DEFAULT_WORKING_HOURS)).toEqual(sp("2026-12-25T16:00:00"));
    // +72 h is Sunday 16:00: Monday 08:00.
    expect(followUpDueAt(sent, "ultimo_72h", DEFAULT_WORKING_HOURS)).toEqual(sp("2026-12-28T08:00:00"));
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
