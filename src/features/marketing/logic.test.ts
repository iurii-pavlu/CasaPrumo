import { describe, expect, it } from "vitest";
import { channelWeeks, siteWeeks } from "@/demo/marketing";
import { financeWeek } from "@/demo/company";
import {
  cac,
  channelRows,
  lateSpend,
  percent1,
  quoteShare,
  ratiosOf,
  roas,
  totals,
  type ChannelFigures,
} from "./logic";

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
      {
        channel: "googleMaps",
        spendCents: null,
        leads: 1,
        quotes: 0,
        orders: 0,
        revenueCents: 0,
        sharedSpendCents: 0,
      },
    ]);
    expect(t.cacCents).toBeNull();
    expect(t.roas).toBeNull();
    expect(t.avgTicketCents).toBeNull();
  });
});

describe("figures of the database (C-12)", () => {
  const row = (f: Partial<ChannelFigures>): ChannelFigures => ({
    channel: "meta",
    cityId: "blumenau",
    spendCents: null,
    leads: 0,
    quotes: 0,
    orders: 0,
    revenueCents: 0,
    ...f,
  });

  it("keeps the spend of every-city campaigns out of a city, and its CAC unknown", () => {
    const figures = [
      row({ spendCents: 10_000, leads: 4, orders: 2, revenueCents: 80_000, spendThrough: "2027-03-10" }),
      row({ cityId: null, spendCents: 5_000, spendThrough: "2027-03-12" }),
      row({ channel: "googleAds", spendCents: 3_000, orders: 1, revenueCents: 50_000 }),
    ];
    const city = channelRows(figures, "blumenau");
    expect(city[0]).toMatchObject({ spendCents: 10_000, sharedSpendCents: 5_000, orders: 2 });
    expect(ratiosOf(city[0]!)).toEqual({ cacCents: null, roas: null });
    expect(ratiosOf(city[1]!)).toEqual({ cacCents: 3_000, roas: 16.7 });
    expect(totals(city)).toMatchObject({ spendCents: 13_000, sharedSpendCents: 5_000, cacCents: null });

    const all = channelRows(figures, "all");
    expect(all[0]).toMatchObject({ spendCents: 15_000, sharedSpendCents: 0, spendThrough: "2027-03-12" });
    expect(totals(all)).toMatchObject({ spendCents: 18_000, cacCents: 6_000, roas: 7.2 });
  });

  it("shows the bot, the assistants and other sources only when they hold something", () => {
    expect(channelRows([], "all").map((r) => r.channel)).toHaveLength(5);
    const rows = channelRows([row({ channel: "other", leads: 1 })], "all");
    expect(rows.at(-1)).toMatchObject({ channel: "other", leads: 1 });
    expect(rows).toHaveLength(6);
  });

  it("tells spend entered as zero from none entered", () => {
    expect(cac(0, 2)).toBe(0);
    expect(cac(null, 2)).toBeNull();
    expect(roas(1, 0)).toBeNull();
    expect(totals(channelRows([row({ orders: 1, revenueCents: 9 })], "all")).spendCents).toBeNull();
  });

  it("names the last day with spend only when days of the period miss it", () => {
    // Last week, seen on Monday: Sunday was not entered.
    expect(lateSpend("2027-03-13", "2027-03-14", "2027-03-15")).toBe("2027-03-13");
    expect(lateSpend("2027-03-14", "2027-03-14", "2027-03-15")).toBeNull();
    // A period that runs up to today: yesterday is enough.
    expect(lateSpend("2027-03-14", "2027-03-15", "2027-03-15")).toBeNull();
    expect(lateSpend(null, "2027-03-15", "2027-03-15")).toBeNull();
  });

  it("gives no share when more quotes were sent than leads came", () => {
    expect(quoteShare({ quotes: 3, leads: 9 })).toBe(33);
    expect(quoteShare({ quotes: 2, leads: 1 })).toBeNull();
    expect(quoteShare({ quotes: 0, leads: 0 })).toBeNull();
  });
});
