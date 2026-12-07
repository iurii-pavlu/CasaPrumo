import { describe, expect, it } from "vitest";
import { applyMultiplier, percentOf, roundCents, sumCents, wholePercent } from "./money";

describe("money in integer centavos", () => {
  it("takes a share in basis points", () => {
    expect(percentOf(53_000, 4_000)).toBe(21_200);
    expect(percentOf(53_000, 150)).toBe(795);
  });
  it("rounds half away from zero", () => {
    expect(roundCents(0.5)).toBe(1);
    expect(roundCents(-0.5)).toBe(-1);
    expect(percentOf(1, 5_000)).toBe(1);
  });
  it("applies a price step multiplier", () => {
    expect(applyMultiplier(38_000, 10_000)).toBe(38_000);
    expect(applyMultiplier(38_000, 12_000)).toBe(45_600);
  });
  it("computes whole percent and guards zero", () => {
    expect(wholePercent(25_305, 53_000)).toBe(48);
    expect(wholePercent(1, 0)).toBe(0);
  });
  it("rejects non-integer amounts", () => {
    expect(() => sumCents([100, 0.5])).toThrow();
    expect(sumCents([100, 250])).toBe(350);
  });
});
