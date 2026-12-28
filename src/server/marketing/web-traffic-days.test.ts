import { describe, expect, it } from "vitest";
import type { DailyCount } from "@/server/analytics/types";
import { planTraffic, type TrafficDay } from "./web-traffic-days";

const RANGE = { from: "2027-01-09", to: "2027-01-14" };
const TODAY = "2027-01-15";

const count = (days: Record<string, number> = {}, hidden = false): DailyCount => ({
  days: new Map(Object.entries(days).map(([day, n]) => [`2027-01-${day}`, n])),
  hidden,
});
const plan = (
  { visits = count(), presses = count(), ai = count(), aiPresses = count() } = {},
  saved: TrafficDay[] = [],
  first: { visit: string | null; press: string | null } = { visit: null, press: null },
) =>
  planTraffic({
    report: { sessions: visits, whatsappClicks: presses, aiSessions: ai, aiWhatsappClicks: aiPresses },
    saved,
    first,
    range: RANGE,
    today: TODAY,
  });
/** [day of January, visits, presses, assistants' visits, assistants' presses] */
const short = (days: readonly TrafficDay[]) =>
  days.map((d) => [d.date.slice(8), d.sessions, d.whatsappClicks, d.aiSessions, d.aiWhatsappClicks]);

describe("what a read does to the saved days of the site (C-24)", () => {
  it("knows nothing before the first visit ever, and a zero after it", () => {
    const { changed } = plan({ visits: count({ "10": 5, "12": 7 }) });
    expect(short(changed)).toEqual([
      ["10", 5, null, 0, null],
      ["11", 0, null, 0, null],
      ["12", 7, null, 0, null],
      // 13 and 14 are still being counted: no row is not a zero yet.
    ]);
    // The site was counted before this range, so a silent day of it is a zero.
    expect(
      short(plan({ visits: count({ "10": 5 }) }, [], { visit: "2026-12-01", press: null }).changed)[0],
    ).toEqual(["09", 0, null, 0, null]);
    expect(plan()).toEqual({ changed: [], leftOut: [] });
  });

  it("does not take «the button does not report» for «nobody pressed»", () => {
    const visits = count({ "09": 4, "10": 5, "11": 6, "14": 8 });
    expect(short(plan({ visits, presses: count({ "10": 2 }) }).changed)).toEqual([
      ["09", 4, null, 0, null],
      ["10", 5, 2, 0, 0],
      ["11", 6, 0, 0, 0],
      ["12", 0, 0, 0, 0],
      ["14", 8, 0, 0, 0],
    ]);
    expect(short(plan({ visits }, [], { visit: "2026-12-01", press: "2026-12-05" }).changed)[0]).toEqual([
      "09",
      4,
      0,
      0,
      0,
    ]);
  });

  it("writes only what differs, each day whole, and a second read of the same writes nothing", () => {
    const answer = {
      visits: count({ "12": 7, "14": 30 }),
      presses: count({ "12": 1, "14": 3 }),
      ai: count({ "14": 4 }),
      aiPresses: count({ "14": 1 }),
    };
    const first = plan(answer).changed;
    expect(short(first)).toEqual([
      ["12", 7, 1, 0, 0],
      ["14", 30, 3, 4, 1],
    ]);
    const known = { visit: "2027-01-12", press: "2027-01-12" };
    expect(plan(answer, first, known).changed).toEqual([]);
    // Google finished the day later.
    const later = plan({ ...answer, visits: count({ "12": 7, "14": 34 }) }, first, known);
    expect(short(later.changed)).toEqual([["14", 34, 3, 4, 1]]);
  });

  it("keeps a saved day Google is still working on, and turns an older silent one into zero", () => {
    const day = (date: string): TrafficDay => ({
      date,
      sessions: 9,
      whatsappClicks: null,
      aiSessions: 0,
      aiWhatsappClicks: null,
    });
    const saved = [day("2027-01-12"), day("2027-01-13"), day("2027-01-14")];
    expect(short(plan({}, saved, { visit: "2027-01-12", press: null }).changed)).toEqual([
      ["12", 0, null, 0, null],
    ]);
  });

  it("does not know the assistants' part when it is larger than the whole", () => {
    expect(
      short(
        plan({
          visits: count({ "14": 3, "13": 5 }),
          presses: count({ "13": 1, "14": 1 }),
          ai: count({ "14": 4, "13": 2 }),
          aiPresses: count({ "13": 2 }),
        }).changed,
      ),
    ).toEqual([
      ["13", 5, 1, null, null],
      ["14", 3, 1, null, null],
    ]);
  });

  it("takes no missing row for a zero where Google kept rows back", () => {
    const { changed, leftOut } = plan(
      {
        visits: count({ "10": 5, "12": 7 }, true),
        presses: count({ "10": 1 }, true),
        ai: count({ "10": 1 }, true),
      },
      [],
      { visit: "2027-01-10", press: "2027-01-10" },
    );
    expect(short(changed)).toEqual([
      // The assistants' presses were not kept back: none is a zero.
      ["10", 5, 1, 1, 0],
      ["12", 7, null, null, null],
    ]);
    expect(leftOut).toEqual(["2027-01-11"]);
  });
});
