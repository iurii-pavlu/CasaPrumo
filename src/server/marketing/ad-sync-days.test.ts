import { describe, expect, it } from "vitest";
import type { SpendDay } from "@/features/marketing/ad-spend";
import type { AdsDay, AdsReport } from "@/server/ads/types";
import { linkCampaigns, planSync, syncRange, type KnownLink } from "./ad-sync-days";

const TODAY = "2027-01-15";
const RANGE = syncRange(TODAY, null);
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
const report = (days: AdsDay[], unreadable: AdsReport["unreadable"] = []): AdsReport => ({
  days,
  unreadable,
});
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
const plan = (r: AdsReport, known: KnownLink[] = [], days: SpendDay[] = []) => {
  const links = linkCampaigns(r, known, campaigns, "meta");
  const { changed, leftOut } = planSync(r, links, known, days, RANGE, TODAY);
  return {
    links: Object.fromEntries(links.map((l) => [l.externalId, l.campaignId])),
    changed: changed.map((d) => [d.campaignId, d.date, d.spendCents]),
    leftOut: leftOut.map((d) => `${d.campaignId} ${d.date}`),
  };
};

describe("the days a read covers", () => {
  it("is the 28 days up to yesterday, longer after a pause, at most 90", () => {
    expect(RANGE).toEqual({ from: "2026-12-18", to: "2027-01-14" });
    expect(syncRange(TODAY, "2027-01-13")).toEqual(RANGE);
    expect(syncRange(TODAY, "2026-12-01")).toEqual({ from: "2026-12-02", to: "2027-01-14" });
    expect(syncRange(TODAY, "2026-01-01")).toEqual({ from: "2026-10-17", to: "2027-01-14" });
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
    });
    const after = saved("c5", "2027-01-14", 1500, { impressions: 200, clicks: 10 });
    expect(plan(r, [], [after]).changed).toEqual([]);
  });

  it("keeps a typed day the platform is silent about, and a count it did not give", () => {
    const typed = saved("c5", "2027-01-13", 700, { source: "manual" });
    const r = report([day("1", "IG05", "2027-01-14", 1000)]);
    expect(plan(r, [], [typed]).changed).toEqual([["c5", "2027-01-14", 1000]]);
    const counted = saved("c5", "2027-01-14", 900, { source: "manual", conversations: 4 });
    const links = linkCampaigns(r, [], campaigns, "meta");
    expect(planSync(r, links, [], [counted], RANGE, TODAY).changed).toMatchObject([
      { spendCents: 1000, conversations: 4 },
    ]);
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
    });
  });

  it("does not lower a day because a campaign that spent on it is gone from the report", () => {
    const known = [{ externalId: "2", campaignId: "c5", lastSpendDay: "2027-01-12" }];
    const r = report([day("1", "IG05 A", "2027-01-12", 1000), day("1", "IG05 A", "2027-01-13", 1000)]);
    expect(plan(r, known, [saved("c5", "2027-01-12", 1500)])).toMatchObject({
      changed: [["c5", "2027-01-13", 1000]],
      leftOut: ["c5 2027-01-12"],
    });
    // Its last spend is older than the days read: nothing is missing.
    const old = [{ externalId: "2", campaignId: "c5", lastSpendDay: "2026-12-01" }];
    expect(plan(r, old).leftOut).toEqual([]);
  });

  it("moves the money with the code: the same day is not counted for both campaigns", () => {
    const known = [{ externalId: "1", campaignId: "c5", lastSpendDay: "2027-01-14" }];
    const r = report([day("1", "IG06 Reels", "2027-01-14", 1000)]);
    const days = [
      saved("c5", "2027-01-14", 1000),
      // Typed by a person, and a day older than the read: both stay.
      saved("c5", "2027-01-13", 300, { source: "manual" }),
      saved("c5", "2026-12-01", 200),
    ];
    expect(plan(r, known, days).changed.sort()).toEqual([
      ["c5", "2027-01-14", 0],
      ["c6", "2027-01-14", 1000],
    ]);
  });
});
