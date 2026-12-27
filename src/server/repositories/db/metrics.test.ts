import { describe, expect, it } from "vitest";
import type { SourcePerformance } from "@/server/metrics/channels";
import { asSeenBy } from "@/features/metrics/logic";
import { demoMetricsData } from "../demo";
import { channelsOf, omtmOf, TREND_DAYS, unitEconomicsOf } from "./metrics";

describe("OMTM from daily counts (B-34b)", () => {
  it("counts today and the 6 days before, compares with the week before and rolls the trend", () => {
    const days = [
      { day: "2026-12-21", leads: 4, agreed: 2 },
      { day: "2026-12-15", leads: 6, agreed: 1 }, // 7th day of the week: counts
      { day: "2026-12-14", leads: 10, agreed: 1 }, // the week before
    ];
    const { omtm, trend } = omtmOf(days, "2026-12-21", 25, 20);
    expect(omtm).toEqual({
      agreed: 3,
      leads: 10,
      targetPercent: 25,
      alertBelowPercent: 20,
      changeVsLastWeekPp: 30 - 10,
    });
    expect(trend).toHaveLength(TREND_DAYS);
    expect(trend[0]).toEqual({ date: "2026-12-10", percent: null });
    expect(trend[4]).toEqual({ date: "2026-12-14", percent: 10 });
    expect(trend.at(-2)).toEqual({ date: "2026-12-20", percent: Math.round((2 / 16) * 100) });
    expect(trend.at(-1)).toEqual({ date: "2026-12-21", percent: 30 });
  });

  it("gives no share and no change without leads", () => {
    const { omtm, trend } = omtmOf([], "2026-12-21", 25, 20);
    expect(omtm).toMatchObject({ agreed: 0, leads: 0, changeVsLastWeekPp: null });
    expect(trend.every((p) => p.percent === null)).toBe(true);
  });
});

const TODAY = "2027-01-16";
const source = (
  name: SourcePerformance["source"],
  figures: Partial<SourcePerformance>,
): SourcePerformance => ({
  source: name,
  spendCents: null,
  spendThrough: null,
  dialogs: 0,
  leads: 0,
  agreed: 0,
  paid: 0,
  revenueCents: 0,
  ...figures,
});

describe("channels from the lead sources (B-34b, C-07)", () => {
  const rows = [
    source("ig_ads", {
      spendCents: 42_000,
      spendThrough: "2027-01-15",
      dialogs: 5,
      leads: 4,
      agreed: 2,
      paid: 2,
      revenueCents: 90_000,
    }),
    source("referral", { dialogs: 1, leads: 1, agreed: 1, paid: 1, revenueCents: 70_000 }),
  ];

  it("lists every channel in the screen's order, spend unknown where none was entered", () => {
    const channels = channelsOf(rows, TODAY);
    expect(channels.map((c) => c.channel)).toEqual([
      "metaWhatsapp",
      "instagramBot",
      "googleAds",
      "googleMaps",
      "referrals",
      "aiAssistants",
      "partnersB2b",
    ]);
    expect(channels[0]).toEqual({
      channel: "metaWhatsapp",
      spendCents: 42_000,
      spendLate: null,
      dialogs: 5,
      leads: 4,
      agreed: 2,
      paid: 2,
      revenueCents: 90_000,
    });
    expect(channels.slice(1).every((c) => c.spendCents === null)).toBe(true);
  });

  it("the site, other campaigns and orders of no source share one last row, so nothing is lost from the total", () => {
    const channels = channelsOf(
      [
        ...rows,
        source("site", { dialogs: 5, leads: 3 }),
        source("other", { spendCents: 1_000, spendThrough: "2027-01-10", paid: 1, revenueCents: 30_000 }),
        source(null, { paid: 1, revenueCents: 10_000 }),
      ],
      TODAY,
    );
    expect(channels.at(-1)).toEqual({
      channel: "other",
      spendCents: 1_000,
      spendLate: "2027-01-10",
      dialogs: 5,
      leads: 3,
      agreed: 0,
      paid: 2,
      revenueCents: 40_000,
    });
    // 43 000 ÷ 5 orders, whatever their channel; the average ticket over the same 5.
    const unit = unitEconomicsOf(channels, null);
    expect(unit).toMatchObject({
      paidOrders: 5,
      avgTicketCents: 40_000,
      margin: null,
      blended: { spendCents: 43_000, paid: 5, spendLate: "2027-01-10" },
    });
    expect(unit.channels.map((c) => c.channel)).toEqual(["metaWhatsapp", "other"]);
  });

  it("knows no CAC and no ticket without spend and orders", () => {
    expect(unitEconomicsOf(channelsOf([], TODAY), "hidden")).toEqual({
      paidOrders: 0,
      avgTicketCents: null,
      margin: "hidden",
      blended: { spendCents: null, paid: 0, spendLate: null },
      channels: [],
      marginToCacNorm: 3,
    });
  });
});

describe("the demo set as a manager sees it (C-11, BACKEND §4.5)", () => {
  it("keeps everything for the owner, and hides the margin and its definitions from a manager", () => {
    expect(asSeenBy("owner", demoMetricsData)).toBe(demoMetricsData);
    const seen = asSeenBy("manager", demoMetricsData);
    expect(seen.unitEconomics.margin).toBe("hidden");
    expect(seen.definitions.some((d) => d.ownerOnly)).toBe(false);
    expect(seen.definitions.map((d) => d.key)).toContain("cac");
    expect(seen.unitEconomics.blended).toEqual(demoMetricsData.unitEconomics.blended);
  });
});
