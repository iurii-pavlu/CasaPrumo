import { describe, expect, it } from "vitest";
import { channelWeeks, siteWeeks } from "@/demo/marketing";
import { financeWeek } from "@/demo/company";
import { channelRows, percent1, totals } from "./logic";

describe("marketing seed", () => {
  it("matches the Billboard mockup for Blumenau", () => {
    const rows = channelRows(channelWeeks, "blumenau");
    expect(rows.map((r) => r.channel)).toEqual([
      "meta",
      "googleAds",
      "googleMaps",
      "referrals",
      "partnersB2b",
    ]);
    const t = totals(rows);
    expect(t).toMatchObject({ spendCents: 30_000, leads: 9, quotes: 3, orders: 3, revenueCents: 253_500 });
    expect(t.cacCents).toBe(10_000);
    expect(t.avgTicketCents).toBe(84_500);
    expect(t.roas).toBe(8.5);
    const site = siteWeeks.find((s) => s.cityId === "blumenau")!;
    expect(percent1(site.whatsappClicks, site.visits)).toBe(8);
  });

  it("adds up to the company week for all cities", () => {
    const t = totals(channelRows(channelWeeks, "all"));
    expect(t.leads).toBe(14);
    expect(t.quotes).toBe(5);
    expect(t.revenueCents).toBe(financeWeek.revenueCents);
    expect(t.avgTicketCents).toBe(81_167);
    expect(channelRows(channelWeeks, "all")).toHaveLength(5);
  });
});

describe("totals", () => {
  it("leaves CAC and ROAS empty without orders or spend", () => {
    const t = totals([
      { channel: "googleMaps", spendCents: null, leads: 1, quotes: 0, orders: 0, revenueCents: 0 },
    ]);
    expect(t.cacCents).toBeNull();
    expect(t.roas).toBeNull();
    expect(t.avgTicketCents).toBeNull();
  });
});
