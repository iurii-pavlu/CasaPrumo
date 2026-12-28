import { describe, expect, it } from "vitest";
import type { SpendDay } from "@/features/marketing/ad-spend";
import type { AdsDay, AdsReport } from "@/server/ads/types";
import { linkCampaigns, planSync, syncRange, type KnownLink } from "./ad-sync-days";

const TODAY = "2027-01-15";
const RANGE = syncRange(TODAY, null, 28);
const campaigns = [
  { id: "c5", code: "IG05", name: "Cortinas", channel: "meta" as const },
  { id: "c6", code: "IG06", name: "TV", channel: "meta" as const },
  { id: "g1", code: "GA01", name: "Marca", channel: "google_ads" as const },
];
const day = (externalId: string, name: string, date: string, spendCents: number, more = {}): AdsDay => ({
  externalId,
  name,
  date,
  spendCents,
  impressions: 100,
  clicks: 5,
  conversations: null,
  ...more,
});
/** The account's total is the campaigns' own sum unless given. */
const report = (
  days: AdsDay[],
  unreadable: AdsReport["unreadable"] = [],
  totals: Record<string, number> = {},
): AdsReport => {
  const sums: Record<string, number> = {};
  for (const d of days) sums[d.date] = (sums[d.date] ?? 0) + d.spendCents;
  return {
    days,
    unreadable,
    totals: Object.entries({ ...sums, ...totals }).map(([date, spendCents]) => ({ date, spendCents })),
  };
};
const saved = (campaignId: string, date: string, spendCents: number, more = {}): SpendDay => ({
  campaignId,
  date,
  spendCents,
  impressions: 100,
  clicks: 5,
  conversations: null,
  source: "api",
  version: 1,
  ...more,
});
const run = (r: AdsReport, known: KnownLink[] = [], days: SpendDay[] = []) =>
  planSync({ report: r, known, campaigns, channel: "meta", saved: days, range: RANGE, today: TODAY });
const plan = (r: AdsReport, known: KnownLink[] = [], days: SpendDay[] = []) => {
  const { links, changed, leftOut, gone } = run(r, known, days);
  return {
    links: Object.fromEntries(links.map((l) => [l.externalId, l.campaignId])),
    changed: changed.map((d) => [d.campaignId, d.date, d.spendCents]),
    leftOut: leftOut.map((d) => `${d.campaignId} ${d.date}`),
    gone: gone.map((d) => `${d.campaignId} ${d.date}`),
  };
};

describe("the days a read covers", () => {
  it("is the platform's days up to yesterday, longer after a pause, at most 90", () => {
    expect(RANGE).toEqual({ from: "2026-12-18", to: "2027-01-14" });
    expect(syncRange(TODAY, "2027-01-13", 28)).toEqual(RANGE);
    expect(syncRange(TODAY, "2026-12-01", 28)).toEqual({ from: "2026-12-02", to: "2027-01-14" });
    expect(syncRange(TODAY, "2026-01-01", 28)).toEqual({ from: "2026-10-17", to: "2027-01-14" });
    expect(syncRange(TODAY, null, 35)).toEqual({ from: "2026-12-11", to: "2027-01-14" });
  });
});

describe("whose spend a platform campaign is", () => {
  const seen = (name: string, was: string | null = null) =>
    linkCampaigns(
      report([day("1", name, "2027-01-14", 100)]),
      was ? [{ externalId: "1", campaignId: was, lastSpendDay: null }] : [],
      campaigns,
      "meta",
    )[0]!.campaignId;

  it("goes by one code in the name, never by the name alone or another channel's code", () => {
    expect(seen("IG05 Cortinas · Reels")).toBe("c5");
    expect(seen("Cortinas")).toBeNull();
    expect(seen("GA01 Marca")).toBeNull();
    expect(seen("IG05 e IG06")).toBeNull();
  });

  it("stays when the code is taken out of the name, and moves with another code", () => {
    expect(seen("Reels", "c5")).toBe("c5");
    expect(seen("IG05 e IG06", "c6")).toBe("c6");
    expect(seen("IG06 Reels", "c5")).toBe("c6");
  });

  it("takes the newest name and adds up what the campaign spent", () => {
    const [link] = linkCampaigns(
      report([day("1", "IG05", "2027-01-14", 0), day("1", "velho", "2027-01-12", 250)]),
      [],
      campaigns,
      "meta",
    );
    expect(link).toMatchObject({
      name: "IG05",
      campaignId: "c5",
      recentSpendCents: 250,
      lastSpendDay: "2027-01-12",
    });
  });
});

describe("what a read changes", () => {
  it("adds up campaigns with one code, replaces typed days, and changes nothing the second time", () => {
    const r = report([
      day("1", "IG05 A", "2027-01-14", 1000),
      day("2", "IG05 B", "2027-01-14", 500),
      day("3", "sem código", "2027-01-14", 900),
    ]);
    const typed = saved("c5", "2027-01-14", 1400, { source: "manual", impressions: null });
    expect(plan(r, [], [typed])).toEqual({
      links: { 1: "c5", 2: "c5", 3: null },
      changed: [["c5", "2027-01-14", 1500]],
      leftOut: [],
      gone: [],
    });
    const after = saved("c5", "2027-01-14", 1500, { impressions: 200, clicks: 10 });
    expect(plan(r, [], [after]).changed).toEqual([]);
  });

  it("keeps a typed day the platform is silent about, and a count it did not give", () => {
    const typed = saved("c5", "2027-01-13", 700, { source: "manual" });
    const r = report([day("1", "IG05", "2027-01-14", 1000)]);
    expect(plan(r, [], [typed]).changed).toEqual([["c5", "2027-01-14", 1000]]);
    const counted = saved("c5", "2027-01-14", 900, { source: "manual", conversations: 4 });
    expect(run(r, [], [counted]).changed).toMatchObject([{ spendCents: 1000, conversations: 4 }]);
  });

  it("leaves a day as it was when a part of its sum is unreadable or impossible", () => {
    const r = report(
      [
        day("1", "IG05 A", "2027-01-14", 1000),
        day("1", "IG05 A", "2027-01-13", 800),
        day("3", "IG06", "2027-01-14", 10_000_001),
      ],
      [{ externalId: "2", name: "IG05 B", date: "2027-01-14" }],
    );
    expect(plan(r, [], [saved("c5", "2027-01-14", 1500)])).toEqual({
      links: { 1: "c5", 2: "c5", 3: "c6" },
      changed: [["c5", "2027-01-13", 800]],
      leftOut: ["c5 2027-01-14", "c6 2027-01-14"],
      gone: [],
    });
  });

  it("does not lower a day because a campaign that spent on it is gone from the report", () => {
    const known = [{ externalId: "2", campaignId: "c5", lastSpendDay: "2027-01-12" }];
    const r = report([day("1", "IG05 A", "2027-01-12", 1000), day("1", "IG05 A", "2027-01-13", 1000)]);
    expect(plan(r, known, [saved("c5", "2027-01-12", 1500)])).toMatchObject({
      changed: [["c5", "2027-01-13", 1000]],
      leftOut: [],
      gone: ["c5 2027-01-12"],
    });
    // Its last spend is older than the days read: nothing is missing.
    const old = [{ externalId: "2", campaignId: "c5", lastSpendDay: "2026-12-01" }];
    expect(plan(r, old).gone).toEqual([]);
  });

  it("takes over a typed or CSV day that Meta confirms, once", () => {
    const r = report([day("1", "IG05", "2027-01-14", 5000)]);
    const csv = saved("c5", "2027-01-14", 5000, { source: "csv" });
    expect(plan(r, [], [csv]).changed).toEqual([["c5", "2027-01-14", 5000]]);
    expect(plan(r, [], [{ ...csv, source: "api" }]).changed).toEqual([]);
  });
});

describe("a campaign that gets another code", () => {
  const known = [{ externalId: "1", campaignId: "c5", lastSpendDay: "2027-01-14" }];
  const r = report([day("1", "IG06 Reels", "2027-01-14", 5000)]);
  /** What the panel holds after the read, per day of both campaigns. */
  const held = (days: SpendDay[], of: AdsReport = r) => {
    const after = new Map(days.map((d) => [`${d.campaignId} ${d.date}`, d.spendCents]));
    for (const d of run(of, known, days).changed) after.set(`${d.campaignId} ${d.date}`, d.spendCents);
    return Object.fromEntries(after);
  };

  it("takes its money along, however the day was entered: R$ 50 stays R$ 50", () => {
    for (const day of [
      saved("c5", "2027-01-14", 5000),
      saved("c5", "2027-01-14", 5000, { source: "csv" }),
      saved("c5", "2027-01-14", 5000, { source: "manual" }),
      // Corrected by hand since the last read.
      saved("c5", "2027-01-14", 6000, { source: "manual" }),
    ])
      expect(held([day]), `${day.source} ${day.spendCents}`).toEqual({
        "c5 2027-01-14": 0,
        "c6 2027-01-14": 5000,
      });
  });

  it("leaves the days it does not report and the money of the others with the old code", () => {
    const days = [
      saved("c5", "2027-01-14", 7000),
      saved("c5", "2027-01-13", 300, { source: "manual" }),
      saved("c5", "2026-12-01", 200),
    ];
    const both = report([
      day("1", "IG06 Reels", "2027-01-14", 5000),
      day("2", "IG05 Outra", "2027-01-14", 2000),
    ]);
    expect(held(days, both)).toEqual({
      "c5 2027-01-14": 2000,
      "c6 2027-01-14": 5000,
      "c5 2027-01-13": 300,
      "c5 2026-12-01": 200,
    });
  });

  it("takes along a number the platform does not give, and leaves «not known» behind, never 0", () => {
    const typed = (campaignId: string, conversations: number | null) =>
      saved(campaignId, "2027-01-14", 5000, { source: "csv", conversations });
    const counts = (days: SpendDay[], of: AdsReport = r) =>
      Object.fromEntries(run(of, known, days).changed.map((d) => [d.campaignId, d.conversations]));
    expect(counts([typed("c5", 5)])).toEqual({ c5: null, c6: 5 });
    expect(counts([typed("c5", null)])).toEqual({ c5: null, c6: null });
    // Views and clicks were given for the new campaign, so none are left at the old one.
    expect(run(r, known, [typed("c5", 5)]).changed.find((d) => d.campaignId === "c5")).toMatchObject({
      spendCents: 0,
      impressions: 0,
      clicks: 0,
    });
    // The new campaign has a number of its own: both stay where they were.
    expect(counts([typed("c5", 5), typed("c6", 3)])).toEqual({ c5: 5, c6: 3 });
    // Another campaign keeps the old code on that day: the number stays with it.
    const shared = report([
      day("1", "IG06 Reels", "2027-01-14", 5000),
      day("2", "IG05 Outra", "2027-01-14", 2000),
    ]);
    expect(counts([typed("c5", 5)], shared)).toEqual({ c5: 5, c6: null });
    // The platform gives the number itself: it is not added to the typed one.
    const given = report([day("1", "IG06 Reels", "2027-01-14", 5000, { conversations: 4 })]);
    expect(counts([typed("c5", 5)], given)).toEqual({ c5: 0, c6: 4 });
  });

  it("leaves such a number where it was when the day goes to two campaigns", () => {
    const two = [...known, { externalId: "2", campaignId: "c5", lastSpendDay: "2027-01-14" }];
    const split = report([day("1", "IG06", "2027-01-14", 100), day("2", "IG07", "2027-01-14", 200)]);
    const { changed } = planSync({
      report: split,
      known: two,
      campaigns: [...campaigns, { id: "c7", code: "IG07", name: "Nichos", channel: "meta" }],
      channel: "meta",
      saved: [saved("c5", "2027-01-14", 300, { conversations: 5 })],
      range: RANGE,
      today: TODAY,
    });
    expect(changed.map((d) => [d.campaignId, d.spendCents, d.conversations])).toEqual([
      ["c6", 100, null],
      ["c7", 200, null],
      ["c5", 0, 5],
    ]);
  });

  it("waits, whole, while one of its days cannot be read, so no money disappears or doubles", () => {
    const days = [saved("c5", "2027-01-14", 5000), saved("c5", "2027-01-13", 1000)];
    const half = report(
      [day("1", "IG06 Reels", "2027-01-13", 1000)],
      [{ externalId: "1", name: "IG06 Reels", date: "2027-01-14" }],
    );
    expect(plan(half, known, days)).toEqual({
      links: { 1: "c5" },
      changed: [],
      leftOut: ["c5 2027-01-14"],
      gone: [],
    });
    const whole = report([
      day("1", "IG06 Reels", "2027-01-13", 1000),
      day("1", "IG06 Reels", "2027-01-14", 5000),
    ]);
    expect(held(days, whole)).toEqual({
      "c5 2027-01-13": 0,
      "c5 2027-01-14": 0,
      "c6 2027-01-13": 1000,
      "c6 2027-01-14": 5000,
    });
  });
});

describe("the panel against the account's own total", () => {
  const none = { cents: 0, dates: [] };

  it("agrees when every campaign is there, one without a code too, and a centavo a campaign is rounding", () => {
    const r = report([day("1", "IG05", "2027-01-14", 1000), day("2", "sem código", "2027-01-14", 300)], [], {
      "2027-01-14": 1302,
    });
    expect(run(r)).toMatchObject({ missing: none, extra: none });
  });

  it("says what a deleted campaign spent, also on a day that lists no campaign at all", () => {
    const r = report([day("1", "IG05", "2027-01-14", 1000)], [], {
      "2027-01-14": 1500,
      "2027-01-10": 700,
    });
    expect(run(r)).toMatchObject({
      missing: { cents: 1200, dates: ["2027-01-10", "2027-01-14"] },
      extra: none,
    });
  });

  it("does not miss the spend the panel kept of a campaign that is gone", () => {
    const known = [{ externalId: "2", campaignId: "c5", lastSpendDay: "2027-01-14" }];
    const r = report([day("1", "IG05 A", "2027-01-14", 1000)], [], { "2027-01-14": 1500 });
    expect(run(r, known, [saved("c5", "2027-01-14", 1500)])).toMatchObject({
      changed: [],
      missing: none,
      extra: none,
    });
  });

  it("says what was typed on top of the account's spend", () => {
    const week = saved("c5", "2027-01-10", 15_000, { source: "manual" });
    expect(run(report([day("1", "IG05", "2027-01-14", 15_000)]), [], [week])).toMatchObject({
      missing: none,
      extra: { cents: 15_000, dates: ["2027-01-10"] },
    });
  });
});
