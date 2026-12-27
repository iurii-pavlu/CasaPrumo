import { describe, expect, it } from "vitest";
import { DEFAULT_WORKING_HOURS, type WorkCalendar } from "@/lib/working-time";
import { followUpDueAt } from "./follow-up-schedule";

// São Paulo time is UTC−3.
const sp = (local: string) => new Date(`${local}-03:00`);
const calendar = (...closed: string[]): WorkCalendar => ({
  hours: DEFAULT_WORKING_HOURS,
  closed: new Set(closed),
});

describe("follow-up schedule (B-18, C-02)", () => {
  it("puts +24 h and +72 h into the working hours", () => {
    const sent = sp("2026-12-24T16:00:00"); // Thursday
    expect(followUpDueAt(sent, "retorno_24h", calendar())).toEqual(sp("2026-12-25T16:00:00"));
    // +72 h is Sunday 16:00: Monday 08:00.
    expect(followUpDueAt(sent, "ultimo_72h", calendar())).toEqual(sp("2026-12-28T08:00:00"));
  });

  it("never falls on a holiday", () => {
    const sent = sp("2026-12-24T16:00:00");
    expect(followUpDueAt(sent, "retorno_24h", calendar("2026-12-25"))).toEqual(sp("2026-12-26T08:00:00"));
    expect(followUpDueAt(sent, "ultimo_72h", calendar("2026-12-25"))).toEqual(sp("2026-12-28T08:00:00"));
  });

  it("keeps the two reminders on different days when a holiday would join them", () => {
    // Friday 12 November 2027 at 13:00; Monday 15 is a holiday: both would fall on Tuesday 08:00.
    const sent = sp("2027-11-12T13:00:00");
    const c = calendar("2027-11-15");
    expect(followUpDueAt(sent, "retorno_24h", c)).toEqual(sp("2027-11-16T08:00:00"));
    expect(followUpDueAt(sent, "ultimo_72h", c)).toEqual(sp("2027-11-17T08:00:00"));
    // Without the holiday nothing changes from B-18: Monday 08:00 and Monday 13:00.
    expect(followUpDueAt(sent, "retorno_24h", calendar())).toEqual(sp("2027-11-15T08:00:00"));
    expect(followUpDueAt(sent, "ultimo_72h", calendar())).toEqual(sp("2027-11-15T13:00:00"));
  });
});
