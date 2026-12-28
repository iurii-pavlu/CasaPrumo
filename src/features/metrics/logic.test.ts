import { describe, expect, it } from "vitest";
import { funnel7d } from "@/demo/company";
import { metricsChannels, omtm, omtmTrend, unitEconomics } from "@/demo/metrics";
import { biggestLoss, cacCents, funnelRows, lateSpendDay, marginToCac, pct, scaleY } from "./logic";

describe("metrics seed", () => {
  it("agrees between the OMTM, the funnel and the channel table", () => {
    const sum = (k: "dialogs" | "leads" | "agreed" | "paid" | "revenueCents" | "spendCents") =>
      metricsChannels.reduce((a, c) => a + (c[k] ?? 0), 0);
    expect(sum("dialogs")).toBe(funnel7d.dialogs);
    expect(sum("leads")).toBe(omtm.leads);
    expect(sum("agreed")).toBe(omtm.agreed);
    expect(sum("paid")).toBe(funnel7d.paid);
    expect(sum("revenueCents")).toBe(338_000);
    expect(Math.round(sum("spendCents") / sum("paid"))).toBe(12_750);
    expect(pct(omtm.agreed, omtm.leads)).toBe(36);
    expect(omtmTrend.at(-1)!.percent - omtmTrend.at(-8)!.percent).toBe(omtm.changeVsLastWeekPp);
  });
});

describe("funnel", () => {
  it("shows the mockup percentages", () => {
    expect(funnelRows(funnel7d).map((r) => r.percent)).toEqual([null, 45, 79, 36, 80, 75]);
    // The last two are shares of 5 agreed quotes and 4 paid orders: too few to trust (BACKEND §20.1).
    expect(funnelRows(funnel7d).map((r) => r.few)).toEqual([false, false, false, false, true, true]);
  });

  it("finds the biggest loss between dialog and lead", () => {
    expect(biggestLoss(funnel7d)).toEqual({ from: "dialogs", to: "leads", lost: 17, of: 31 });
  });
});

describe("scaleY", () => {
  it("maps the range to the chart height, top is max", () => {
    expect(scaleY(50, 10, 50, 200)).toBe(0);
    expect(scaleY(10, 10, 50, 200)).toBe(200);
  });
});

describe("unit economics", () => {
  it("gives the mockup margin R$ 357 · 44%, CAC R$ 210 Meta and R$ 128 blended, and 1,7× Meta CAC", () => {
    const { margin, channels, blended, avgTicketCents } = unitEconomics;
    if (margin === null || margin === "hidden") throw new Error("the demo shows the margin");
    expect(margin.revenueCents).toBe(avgTicketCents);
    expect(margin.marginCents).toBe(
      margin.revenueCents -
        margin.installerCents -
        margin.consumablesCents -
        margin.travelCents -
        margin.taxCents,
    );
    expect(margin.marginCents).toBe(35_700);
    expect(pct(margin.marginCents, margin.revenueCents)).toBe(44);
    const meta = channels.find((c) => c.channel === "metaWhatsapp")!;
    expect(cacCents(meta)).toBe(21_000);
    expect(cacCents(blended)).toBe(12_750);
    expect(Math.round(marginToCac(margin.marginCents, meta)! * 10) / 10).toBe(1.7);
    expect(channels.reduce((a, c) => a + (c.spendCents ?? 0), 0)).toBe(blended.spendCents);
  });
});

describe("CAC", () => {
  it("is spend ÷ orders paid in whole centavos, and unknown without spend or orders", () => {
    expect(cacCents({ spendCents: 20_001, paid: 5 })).toBe(4_000);
    expect(cacCents({ spendCents: 10_000, paid: 3 })).toBe(3_333);
    expect(cacCents({ spendCents: null, paid: 5 })).toBeNull();
    expect(cacCents({ spendCents: 0, paid: 5 })).toBe(0);
    expect(cacCents({ spendCents: 20_001, paid: 0 })).toBeNull();
    // From the exact 33,33…, not from the rounded centavos.
    expect(marginToCac(10_000, { spendCents: 10_000, paid: 3 })).toBe(3);
    expect(marginToCac(-5_000, { spendCents: 10_000, paid: 1 })).toBe(-0.5);
    expect(marginToCac(10_000, { spendCents: null, paid: 3 })).toBeNull();
    expect(marginToCac(10_000, { spendCents: 0, paid: 3 })).toBeNull();
  });

  it("names the last day with spend only when it is before yesterday", () => {
    expect(lateSpendDay("2027-01-16", "2027-01-16")).toBeNull();
    expect(lateSpendDay("2027-01-15", "2027-01-16")).toBeNull();
    expect(lateSpendDay("2027-01-14", "2027-01-16")).toBe("2027-01-14");
    expect(lateSpendDay("2026-12-31", "2027-01-02")).toBe("2026-12-31");
    expect(lateSpendDay(null, "2027-01-16")).toBeNull();
  });
});
