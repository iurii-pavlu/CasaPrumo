import { describe, expect, it } from "vitest";
import { DEFAULT_WORKING_HOURS } from "@/lib/working-time";
import { diffHours, hoursDraftFrom, parseHoursDraft } from "./work-calendar-logic";

describe("working hours form (C-02)", () => {
  it("gives back the stored week unchanged", () => {
    const parsed = parseHoursDraft(hoursDraftFrom(DEFAULT_WORKING_HOURS));
    expect(parsed).toEqual({ ok: true, value: DEFAULT_WORKING_HOURS });
  });

  it("names the wrong day, and a week with no open day", () => {
    const draft = hoursDraftFrom(DEFAULT_WORKING_HOURS);
    expect(
      parseHoursDraft({
        ...draft,
        mon: { open: true, from: "", to: "18:00" },
        tue: { open: true, from: "12:00", to: "12:00" },
      }),
    ).toEqual({ ok: false, errors: { mon: "time", tue: "order" } });
    const closed = Object.fromEntries(
      Object.entries(draft).map(([d, h]) => [d, { ...h, open: false }]),
    ) as typeof draft;
    expect(parseHoursDraft(closed)).toEqual({ ok: false, errors: { week: "closed" } });
  });

  it("lists the changed days", () => {
    const next = { ...DEFAULT_WORKING_HOURS, sat: null, sun: { from: "09:00", to: "11:00" } };
    expect(diffHours(DEFAULT_WORKING_HOURS, next)).toEqual([
      { day: "sat", from: { from: "08:00", to: "12:00" }, to: null },
      { day: "sun", from: null, to: { from: "09:00", to: "11:00" } },
    ]);
  });
});
