import { describe, expect, it } from "vitest";
import { noModifiers, quotes } from "@/demo/quotes";
import {
  calculateQuote,
  estimateMargin,
  suggestUpsells,
  tryEstimateMargin,
  unitPriceCents,
  type QuoteInput,
} from "./calc";
import { findService } from "@/demo/pricing";

const patricia = quotes[0];
const base: QuoteInput = {
  channel: "B2C",
  priceStep: "base",
  items: patricia.items,
  modifiers: noModifiers,
  travelFeeCents: 0,
};

describe("quote calculator (docs/mockups/Quote.dc.html)", () => {
  it("totals R$ 530 and misses the R$ 750 target by R$ 220", () => {
    const q = calculateQuote(base);
    expect(q.lines.map((l) => l.sumCents)).toEqual([38_000, 15_000]);
    expect(q.totalCents).toBe(53_000);
    expect(q.gapToTargetCents).toBe(22_000);
  });

  it("estimates margin R$ 253 · 48% and R$ 391 · 50% with shelves", () => {
    const m = estimateMargin({ totals: calculateQuote(base), travelCostCents: 3_500, adCostCents: 0 });
    expect(m).toMatchObject({ installerCents: 21_200, consumablesCents: 2_200, taxCents: 795 });
    expect(Math.round(m.marginCents / 100)).toBe(253);
    expect(m.marginPercent).toBe(48);

    const shelves = suggestUpsells(base)[0];
    const withShelves = calculateQuote({ ...base, items: shelves.items });
    const m2 = estimateMargin({ totals: withShelves, travelCostCents: 3_500, adCostCents: 0 });
    expect(Math.round(m2.marginCents / 100)).toBe(391);
    expect(m2.marginPercent).toBe(50);
  });

  it("gives no margin, instead of failing the screen, when the engine refuses its inputs", () => {
    const totals = calculateQuote(base);
    const context = {
      installers: [],
      consumablesActualCents: null,
      travelCostCents: 3_500,
      adCostCents: null,
      rules: { defaultInstallerShareBp: 4_000, taxBp: 20_000 },
    };
    expect(tryEstimateMargin({ totals, travelCostCents: 0, adCostCents: 0, context })).toBeNull();
    expect(
      tryEstimateMargin({
        totals,
        travelCostCents: 0,
        adCostCents: 0,
        context: { ...context, rules: { defaultInstallerShareBp: 4_000, taxBp: 150 } },
      })?.marginPercent,
    ).toBeGreaterThan(0);
  });

  it("suggests shelves (→ R$ 780) and the Apartamento Novo combo (R$ 1.190)", () => {
    const ups = suggestUpsells(base);
    expect(ups.map((u) => [u.service.id, u.priceCents, u.totalAfterCents])).toEqual([
      ["shelves-mirrors", 25_000, 78_000],
      ["combo-apartamento-novo", 119_000, 119_000],
    ]);
  });

  it("suggests nothing once the target is met", () => {
    const ups = suggestUpsells(base);
    expect(suggestUpsells({ ...base, items: ups[0].items })).toEqual([]);
  });

  it("applies modifiers to the items subtotal, not to travel", () => {
    const q = calculateQuote({
      ...base,
      travelFeeCents: 5_000,
      modifiers: { highCeiling: true, porcelainPoints: 2, urgent: true },
    });
    expect(q.highCeilingCents).toBe(15_900);
    expect(q.porcelainCents).toBe(16_000);
    expect(q.urgentCents).toBe(13_250);
    expect(q.totalCents).toBe(53_000 + 15_900 + 16_000 + 13_250 + 5_000);
  });

  it("uses the price step for B2C and the B2B price for B2B", () => {
    const tv = findService("tv-hidden-cable")!;
    expect(unitPriceCents(tv, "B2C", "plus20")).toBe(45_600);
    expect(unitPriceCents(tv, "B2B", "plus40")).toBe(32_000);
  });

  it("rejects a quantity below 1", () => {
    expect(() => calculateQuote({ ...base, items: [{ serviceId: "roller-blind", qty: 0 }] })).toThrow();
  });

  it("gives 0% margin on an empty quote", () => {
    const m = estimateMargin({
      totals: calculateQuote({ ...base, items: [] }),
      travelCostCents: 0,
      adCostCents: 0,
    });
    expect(m.marginPercent).toBe(0);
  });
});
