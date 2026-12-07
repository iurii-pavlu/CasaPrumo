import { describe, expect, it } from "vitest";
import { funnel7d } from "@/demo/company";
import { metricsChannels, omtm, omtmTrend } from "@/demo/metrics";
import { biggestLoss, funnelRows, pct, scaleY } from "./logic";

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
  it("gives the mockup margin R$ 357 · 44% and 1,7× Meta CAC", async () => {
    const { unitEconomics: u } = await import("@/demo/metrics");
    const { marginCents } = await import("./logic");
    const m = marginCents(u);
    expect(m).toBe(35_700);
    expect(pct(m, u.avgTicketCents)).toBe(44);
    expect(Math.round((m / u.metaCacCents) * 10) / 10).toBe(1.7);
  });
});
