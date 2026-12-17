import { describe, expect, it } from "vitest";
import { computeMargin, marginInContext, type MarginContext, type MarginInput } from "./margin-engine";

const rules = { defaultInstallerShareBp: 4_000, taxBp: 150 };
const base: MarginInput = {
  revenueCents: 53_000,
  installers: [],
  consumables: { source: "estimate", cents: 2_200 },
  travelCostCents: 3_500,
  adCostCents: 0,
  rules,
};

describe("margin engine (docs/BACKEND.md §4.5)", () => {
  it("matches the quote mockup: R$ 530 → margin R$ 253,05 (4775 bp)", () => {
    const m = computeMargin(base);
    expect(m).toMatchObject({
      revenueCents: 53_000,
      installerCents: 21_200,
      consumablesCents: 2_200,
      travelCostCents: 3_500,
      adCostCents: 0,
      taxCents: 795,
      marginCents: 25_305,
      marginBp: 4_775,
      installerShareBp: 4_000,
      sources: { installer: "default_share", consumables: "estimate", adCost: "cac", travel: "city_tariff" },
    });
  });

  it("pays each installer by their pay model and share of the order", () => {
    const m = computeMargin({
      ...base,
      revenueCents: 100_000,
      installers: [
        { orderShareBp: 6_000, terms: { type: "pct_of_job", shareBp: 4_000 } },
        { orderShareBp: 4_000, terms: { type: "pct_of_job", shareBp: 5_000 } },
      ],
    });
    // 100 000 × 40% × 60% + 100 000 × 50% × 40%
    expect(m.installerCents).toBe(24_000 + 20_000);
    expect(m.sources.installer).toBe("pay_model");
    // Two different shares: the screen shows no single percent.
    expect(m.installerShareBp).toBeNull();
  });

  it("counts a bonus per order as earned and a fixed salary as nothing", () => {
    const m = computeMargin({
      ...base,
      installers: [
        { orderShareBp: 5_000, terms: { type: "fixed_plus_bonus", bonusPerOrderCents: 3_000 } },
        { orderShareBp: 5_000, terms: { type: "fixed" } },
      ],
    });
    expect(m.installerCents).toBe(1_500);
    expect(m.installerShareBp).toBeNull();
  });

  it("uses the default share for an installer with no pay model", () => {
    const m = computeMargin({
      ...base,
      installers: [
        { orderShareBp: 5_000, terms: null },
        { orderShareBp: 5_000, terms: { type: "pct_of_job", shareBp: 4_000 } },
      ],
    });
    expect(m.installerCents).toBe(21_200);
    expect(m.sources.installer).toBe("default_share");
    expect(m.installerShareBp).toBe(4_000);
  });

  it("marks an unknown ad cost and counts it as zero", () => {
    const m = computeMargin({ ...base, adCostCents: null });
    expect(m.adCostCents).toBe(0);
    expect(m.sources.adCost).toBe("none");
    expect(m.marginCents).toBe(25_305);
  });

  it("marks a city without a travel tariff and leaves the road out", () => {
    const m = computeMargin({ ...base, adCostCents: null, travelCostCents: null });
    expect(m.travelCostCents).toBe(0);
    expect(m.sources.travel).toBe("missing");
    expect(m.marginCents).toBe(25_305 + 3_500);
    expect(computeMargin({ ...base, travelCostCents: 0 }).sources.travel).toBe("city_tariff");
  });

  it("subtracts a known ad cost", () => {
    expect(computeMargin({ ...base, adCostCents: 10_000 }).marginCents).toBe(15_305);
  });

  it("prefers the stock used over the estimate in a context", () => {
    const context: MarginContext = {
      installers: [],
      consumablesActualCents: 4_100,
      travelCostCents: 3_500,
      adCostCents: null,
      rules,
    };
    const actual = marginInContext(context, 53_000, 2_200);
    expect(actual.consumablesCents).toBe(4_100);
    expect(actual.sources.consumables).toBe("actual");
    const estimate = marginInContext({ ...context, consumablesActualCents: null }, 53_000, 2_200);
    expect(estimate.consumablesCents).toBe(2_200);
    expect(estimate.sources.consumables).toBe("estimate");
    // Recorded zero use is a fact, not a missing record.
    expect(marginInContext({ ...context, consumablesActualCents: 0 }, 53_000, 2_200).consumablesCents).toBe(
      0,
    );
  });

  it("rounds each component half away from zero to the centavo", () => {
    // Installer 3 × 50% × 50% = 0,75 → 1; tax 3 × 50% = 1,5 → 2
    const m = computeMargin({
      revenueCents: 3,
      installers: [{ orderShareBp: 5_000, terms: { type: "pct_of_job", shareBp: 5_000 } }],
      consumables: { source: "estimate", cents: 0 },
      travelCostCents: 0,
      adCostCents: null,
      rules: { defaultInstallerShareBp: 0, taxBp: 5_000 },
    });
    expect(m.installerCents).toBe(1);
    expect(m.taxCents).toBe(2);
    expect(m.marginCents).toBe(0);
  });

  it("keeps whole centavos at the revenue cap", () => {
    const m = computeMargin({
      ...base,
      revenueCents: 100_000_000,
      installers: [{ orderShareBp: 9_999, terms: { type: "pct_of_job", shareBp: 9_999 } }],
    });
    // 100 000 000 × 0,9999 × 0,9999 = 99 980 001 exactly
    expect(m.installerCents).toBe(99_980_001);
  });

  it("shows a loss as a negative margin and 0 bp on no revenue", () => {
    const loss = computeMargin({ ...base, revenueCents: 5_000 });
    expect(loss.marginCents).toBe(5_000 - 2_000 - 2_200 - 3_500 - 75);
    expect(loss.marginBp).toBe(-5_550);
    const empty = computeMargin({ ...base, revenueCents: 0, consumables: { source: "estimate", cents: 0 } });
    expect(empty.marginCents).toBe(-3_500);
    expect(empty.marginBp).toBe(0);
  });

  it("refuses inputs that are not whole centavos or valid shares", () => {
    expect(() => computeMargin({ ...base, revenueCents: 10.5 })).toThrow(RangeError);
    expect(() => computeMargin({ ...base, revenueCents: -1 })).toThrow(RangeError);
    expect(() => computeMargin({ ...base, revenueCents: 100_000_001 })).toThrow(RangeError);
    expect(() => computeMargin({ ...base, travelCostCents: -1 })).toThrow(RangeError);
    expect(() => computeMargin({ ...base, rules: { ...rules, taxBp: 10_001 } })).toThrow(RangeError);
    expect(() =>
      computeMargin({
        ...base,
        installers: [
          { orderShareBp: 6_000, terms: null },
          { orderShareBp: 5_000, terms: null },
        ],
      }),
    ).toThrow(/more than 10000/);
    expect(() => computeMargin({ ...base, installers: [{ orderShareBp: 0, terms: null }] })).toThrow(
      RangeError,
    );
  });
});
