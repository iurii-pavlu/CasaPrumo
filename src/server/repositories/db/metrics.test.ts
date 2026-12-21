import { describe, expect, it } from "vitest";
import { channelsOf, omtmOf, TREND_DAYS } from "./metrics";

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

describe("channels from event counts (B-34b)", () => {
  it("every channel in the screen's order; sources without a channel are left out; no spend", () => {
    const channels = channelsOf([
      { channel: "ig_ads", stage: "dialog_started", n: 3, valueCents: 0 },
      { channel: "ig_ads", stage: "lead_qualified", n: 3, valueCents: 0 },
      { channel: "ig_ads", stage: "quote_accepted", n: 1, valueCents: 45_000 },
      { channel: "ig_ads", stage: "paid", n: 1, valueCents: 45_000 },
      { channel: "ig_ads", stage: "quote_sent", n: 2, valueCents: 90_000 },
      { channel: "referral", stage: "referral_lead", n: 1, valueCents: 0 },
      { channel: "site", stage: "dialog_started", n: 5, valueCents: 0 },
      { channel: null, stage: "paid", n: 1, valueCents: 10_000 },
    ]);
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
      spendCents: null,
      dialogs: 3,
      leads: 3,
      agreed: 1,
      paid: 1,
      revenueCents: 45_000,
    });
    expect(channels.slice(1).every((c) => c.dialogs + c.leads + c.agreed + c.paid === 0)).toBe(true);
  });
});
