import { describe, expect, it } from "vitest";
import {
  B2B_STEP,
  computeQuote,
  noModifiers,
  QuoteEngineError,
  suggestUpsells,
  unitPriceCents,
  type PricedService,
  type QuoteEngineInput,
  type QuoteRules,
} from "./quote-engine";

const rules: QuoteRules = {
  targetTicketCents: 75_000,
  highCeilingBp: 3_000,
  porcelainPerPointCents: 8_000,
  urgentBp: 2_500,
};

const list: PricedService[] = [
  { id: "tv", basePriceCents: 38_000, b2bPriceCents: 32_000 },
  { id: "blind", basePriceCents: 15_000, b2bPriceCents: 12_000 },
  { id: "odd", basePriceCents: 1_002, b2bPriceCents: 1_001 },
  { id: "shelves", basePriceCents: 25_000, b2bPriceCents: 20_000, upsell: true },
  { id: "small-addon", basePriceCents: 30_000, b2bPriceCents: 25_000, upsell: true },
  { id: "combo", basePriceCents: 119_000, b2bPriceCents: 99_000, upsell: true, combo: true },
];

const base = { code: "base", multiplierBp: 10_000 };
const plus20 = { code: "plus20", multiplierBp: 12_000 };
const input: QuoteEngineInput = {
  channel: "B2C",
  step: base,
  items: [
    { serviceId: "tv", qty: 1 },
    { serviceId: "blind", qty: 1 },
  ],
  modifiers: noModifiers,
  travelFeeCents: 0,
};

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof QuoteEngineError ? error.code : "other";
  }
  return undefined;
}

describe("quote engine: prices (BACKEND §4.2)", () => {
  it("prices B2C lines at the step: R$ 380 + R$ 150 = R$ 530 at Base, R$ 636 at +20", () => {
    const q = computeQuote(input, list, rules);
    expect(q.lines.map((l) => [l.unitPriceCents, l.sumCents])).toEqual([
      [38_000, 38_000],
      [15_000, 15_000],
    ]);
    expect(q).toMatchObject({ itemsSubtotalCents: 53_000, modifiersCents: 0, totalCents: 53_000 });
    expect(computeQuote({ ...input, step: plus20 }, list, rules).totalCents).toBe(63_600);
  });

  it("gives B2B clients the B2B price whatever step is passed", () => {
    expect(computeQuote({ ...input, channel: "B2B", step: plus20 }, list, rules).totalCents).toBe(44_000);
    expect(
      computeQuote({ ...input, channel: "B2B", step: { code: B2B_STEP, multiplierBp: 10_000 } }, list, rules)
        .totalCents,
    ).toBe(44_000);
  });

  it("refuses the B2B step for a B2C client (no discount through the back door)", () => {
    expect(
      codeOf(() => computeQuote({ ...input, step: { code: B2B_STEP, multiplierBp: 10_000 } }, list, rules)),
    ).toBe("B2B_STEP_FOR_B2C");
  });

  it("multiplies quantity after rounding the unit price", () => {
    // 1.002 × 1,25 = 1.252,5 → 1.253 per unit (half away from zero), × 3 = 3.759.
    const q = computeQuote(
      { ...input, step: { code: "plus25", multiplierBp: 12_500 }, items: [{ serviceId: "odd", qty: 3 }] },
      list,
      rules,
    );
    expect(q.lines[0].unitPriceCents).toBe(1_253);
    expect(q.itemsSubtotalCents).toBe(3_759);
  });

  it("rounds a half centavo up, below it down", () => {
    expect(
      unitPriceCents({ id: "a", basePriceCents: 1_002, b2bPriceCents: 0 }, "B2C", {
        code: "x",
        multiplierBp: 12_500,
      }),
    ).toBe(1_253);
    expect(
      unitPriceCents({ id: "b", basePriceCents: 1_001, b2bPriceCents: 0 }, "B2C", {
        code: "x",
        multiplierBp: 12_500,
      }),
    ).toBe(1_251);
  });

  it("refuses a multiplier outside 1…100000 bp", () => {
    for (const multiplierBp of [0, -10_000, 100_001, 1.5])
      expect(codeOf(() => computeQuote({ ...input, step: { code: "x", multiplierBp } }, list, rules))).toBe(
        "INVALID_PRICE_STEP",
      );
  });
});

describe("quote engine: modifiers and travel fee", () => {
  it("high ceiling +30% of the items subtotal", () => {
    const q = computeQuote({ ...input, modifiers: { ...noModifiers, highCeiling: true } }, list, rules);
    expect(q).toMatchObject({ highCeilingCents: 15_900, modifiersCents: 15_900, totalCents: 68_900 });
  });

  it("urgent +25% of the items subtotal", () => {
    const q = computeQuote({ ...input, modifiers: { ...noModifiers, urgent: true } }, list, rules);
    expect(q).toMatchObject({ urgentCents: 13_250, totalCents: 66_250 });
  });

  it("porcelain R$ 80 per point, flat", () => {
    const q = computeQuote({ ...input, modifiers: { ...noModifiers, porcelainPoints: 3 } }, list, rules);
    expect(q).toMatchObject({ porcelainCents: 24_000, totalCents: 77_000 });
  });

  it("high ceiling and urgent add up on the subtotal, they do not compound", () => {
    const q = computeQuote(
      { ...input, modifiers: { highCeiling: true, porcelainPoints: 0, urgent: true } },
      list,
      rules,
    );
    // 30% + 25% of 530 = 291,50, not 530 × 1,3 × 1,25 − 530 = 331,25.
    expect(q.modifiersCents).toBe(29_150);
  });

  it("rounds each percentage modifier on its own, half away from zero", () => {
    // Subtotal 1.002: 30% = 300,6 → 301; 25% = 250,5 → 251.
    const q = computeQuote(
      {
        ...input,
        items: [{ serviceId: "odd", qty: 1 }],
        modifiers: { highCeiling: true, porcelainPoints: 0, urgent: true },
      },
      list,
      rules,
    );
    expect([q.highCeilingCents, q.urgentCents]).toEqual([301, 251]);
  });

  it("adds the travel fee last and never scales it", () => {
    const q = computeQuote(
      { ...input, travelFeeCents: 5_000, modifiers: { highCeiling: true, porcelainPoints: 2, urgent: true } },
      list,
      rules,
    );
    expect(q).toMatchObject({
      highCeilingCents: 15_900,
      porcelainCents: 16_000,
      urgentCents: 13_250,
      travelFeeCents: 5_000,
    });
    expect(q.totalCents).toBe(53_000 + 15_900 + 16_000 + 13_250 + 5_000);
  });

  it("keeps total = subtotal + modifiers + travel fee (the database check)", () => {
    for (const modifiers of [
      noModifiers,
      { highCeiling: true, porcelainPoints: 1, urgent: false },
      { highCeiling: true, porcelainPoints: 7, urgent: true },
    ])
      for (const step of [base, plus20, { code: "plus60", multiplierBp: 16_000 }]) {
        const q = computeQuote({ ...input, step, modifiers, travelFeeCents: 2_500 }, list, rules);
        expect(q.totalCents).toBe(q.itemsSubtotalCents + q.modifiersCents + q.travelFeeCents);
        expect(q.modifiersCents).toBe(q.highCeilingCents + q.porcelainCents + q.urgentCents);
        expect(q.itemsSubtotalCents).toBe(q.lines.reduce((s, l) => s + l.unitPriceCents * l.item.qty, 0));
      }
  });

  it("refuses bad modifiers, quantities, fees and unknown services", () => {
    expect(
      codeOf(() =>
        computeQuote({ ...input, modifiers: { ...noModifiers, porcelainPoints: -1 } }, list, rules),
      ),
    ).toBe("INVALID_MODIFIERS");
    expect(
      codeOf(() =>
        computeQuote({ ...input, modifiers: { ...noModifiers, porcelainPoints: 1.5 } }, list, rules),
      ),
    ).toBe("INVALID_MODIFIERS");
    expect(
      codeOf(() =>
        computeQuote({ ...input, modifiers: { ...noModifiers, porcelainPoints: 201 } }, list, rules),
      ),
    ).toBe("INVALID_MODIFIERS");
    for (const qty of [0, -1, 1.5, 1_000])
      expect(codeOf(() => computeQuote({ ...input, items: [{ serviceId: "tv", qty }] }, list, rules))).toBe(
        "INVALID_QUANTITY",
      );
    for (const travelFeeCents of [-1, 0.5, 100_000_001])
      expect(codeOf(() => computeQuote({ ...input, travelFeeCents }, list, rules))).toBe("INVALID_AMOUNT");
    expect(
      codeOf(() => computeQuote({ ...input, items: [{ serviceId: "nope", qty: 1 }] }, list, rules)),
    ).toBe("UNKNOWN_SERVICE");
    const many = Array.from({ length: 51 }, () => ({ serviceId: "blind", qty: 1 }));
    expect(codeOf(() => computeQuote({ ...input, items: many }, list, rules))).toBe("TOO_MANY_ITEMS");
  });

  it("refuses a negative or fractional price in the list or the rules", () => {
    const bad = [...list, { id: "neg", basePriceCents: -100, b2bPriceCents: 0 }];
    expect(codeOf(() => computeQuote({ ...input, items: [{ serviceId: "neg", qty: 1 }] }, bad, rules))).toBe(
      "INVALID_AMOUNT",
    );
    expect(codeOf(() => computeQuote(input, list, { ...rules, urgentBp: 10_001 }))).toBe("INVALID_AMOUNT");
    expect(codeOf(() => computeQuote(input, list, { ...rules, porcelainPerPointCents: 80.5 }))).toBe(
      "INVALID_AMOUNT",
    );
  });

  it("refuses a subtotal or total above R$ 1.000.000", () => {
    const big = [...list, { id: "big", basePriceCents: 100_000_000, b2bPriceCents: 100_000_000 }];
    const two = { ...input, items: [{ serviceId: "big", qty: 2 }] };
    expect(codeOf(() => computeQuote(two, big, rules))).toBe("QUOTE_TOO_LARGE");
    const one = { ...input, items: [{ serviceId: "big", qty: 1 }], travelFeeCents: 1 };
    expect(codeOf(() => computeQuote(one, big, rules))).toBe("QUOTE_TOO_LARGE");
    expect(computeQuote({ ...one, travelFeeCents: 0 }, big, rules).totalCents).toBe(100_000_000);
  });

  it("prices an empty quote at its travel fee", () => {
    const q = computeQuote({ ...input, items: [], travelFeeCents: 4_000 }, list, rules);
    expect(q).toMatchObject({ itemsSubtotalCents: 0, modifiersCents: 0, totalCents: 4_000, targetOk: false });
  });
});

describe("quote engine: target ticket and upsells", () => {
  it("flags R$ 530 below the R$ 750 target, R$ 220 short", () => {
    expect(computeQuote(input, list, rules)).toMatchObject({ targetOk: false, gapToTargetCents: 22_000 });
  });

  it("meets the target exactly at R$ 750", () => {
    const q = computeQuote({ ...input, travelFeeCents: 22_000 }, list, rules);
    expect(q).toMatchObject({ totalCents: 75_000, targetOk: true, gapToTargetCents: 0 });
  });

  it("suggests the cheapest add-on that reaches the target, then combos", () => {
    const ups = suggestUpsells(input, list, rules);
    expect(ups.map((u) => [u.service.id, u.priceCents, u.totalAfterCents])).toEqual([
      ["shelves", 25_000, 78_000],
      ["combo", 119_000, 119_000],
    ]);
    // The add-on keeps the current lines, the combo replaces them.
    expect(ups[0].items).toEqual([...input.items, { serviceId: "shelves", qty: 1 }]);
    expect(ups[1].items).toEqual([{ serviceId: "combo", qty: 1 }]);
  });

  it("prices upsells at the quote's step and channel", () => {
    const b2b = suggestUpsells({ ...input, channel: "B2B" }, list, rules);
    // B2B: 320 + 120 = 440; shelves 200 → 640 misses, add-on 250 → 690 misses; combo 990 reaches.
    expect(b2b.map((u) => [u.service.id, u.priceCents])).toEqual([["combo", 99_000]]);
  });

  it("suggests nothing once the target is met, for an empty quote, or for services already in it", () => {
    expect(
      suggestUpsells({ ...input, items: [...input.items, { serviceId: "shelves", qty: 1 }] }, list, rules),
    ).toEqual([]);
    expect(suggestUpsells({ ...input, items: [] }, list, rules)).toEqual([]);
  });
});
