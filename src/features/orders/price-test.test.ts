import { describe, expect, it } from "vitest";
import { orders } from "@/demo/orders";
import { priceTestRule, priceTestSteps, quoteStepByOrder, seedRefusalReasons } from "@/demo/price-test";
import { averageTicketCents } from "@/demo/selectors";
import type { PriceStepId } from "@/demo/pricing";
import { applyMove, type BoardOrder } from "./logic";
import { ceilingStep, priceTestRows, priceTestTotals, quoteOutcome, type PriceTestRule } from "./price-test";

const rows = (list: readonly BoardOrder[], rule: PriceTestRule = priceTestRule) =>
  priceTestRows(list, quoteStepByOrder, seedRefusalReasons, priceTestSteps, rule);
const byStep = (list: ReturnType<typeof rows>, step: PriceStepId) => list.find((r) => r.step === step)!;

describe("price test", () => {
  it("matches the Orders chat: +20% has 4 accepted of 6, no «дорого»", () => {
    const plus20 = byStep(rows(orders), "plus20");
    expect(plus20).toMatchObject({ sent: 6, accepted: 4, refused: 0, tooExpensive: 0 });
  });

  it("counts Lucas's «дорого» at +40% and Vinicius's silence at Base", () => {
    const r = rows(orders);
    expect(byStep(r, "plus40")).toMatchObject({ sent: 3, accepted: 2, refused: 1, tooExpensive: 1 });
    expect(byStep(r, "base")).toMatchObject({ sent: 5, accepted: 3, refused: 1, tooExpensive: 0 });
    expect(byStep(r, "plus60").sent).toBe(0);
    expect(byStep(r, "b2b").sent).toBe(0);
  });

  it("every step is below 30 quotes, so nothing is a ceiling yet", () => {
    const r = rows(orders);
    expect(r.every((row) => row.belowMinN)).toBe(true);
    expect(ceilingStep(r)).toBeNull();
  });

  it("totals: 14 quotes, 9 accepted, average ticket of accepted quotes", () => {
    const totals = priceTestTotals(rows(orders));
    expect(totals).toMatchObject({ sent: 14, accepted: 9, refused: 2, tooExpensive: 1 });
    // 7 paid (sprint average R$ 812) + #0145 R$ 980 + #0146 R$ 810 → R$ 830,44.
    expect(totals.avgTicketCents).toBe(83_044);
    expect(averageTicketCents()).toBe(81_200);
  });

  it("only orders that left the pipeline with a quote count", () => {
    expect(quoteOutcome("job_scheduled")).toBe("accepted");
    expect(quoteOutcome("quote_sent")).toBe("pending");
    expect(quoteOutcome("visit_scheduled")).toBe("pending");
    expect(quoteOutcome("lost")).toBe("refused");
    const tagged = Object.keys(quoteStepByOrder);
    expect(orders.filter((o) => tagged.includes(o.number)).every((o) => o.amountCents !== null)).toBe(true);
  });

  it("follows the board: Ana lost «дорого» adds to +20%", () => {
    const moved = applyMove(orders, "#0142", "lost", { refusalReason: "too_expensive" });
    expect(byStep(rows(moved), "plus20")).toMatchObject({ sent: 6, refused: 1, tooExpensive: 1 });
  });

  it("flags the ceiling with enough quotes and over half the refusals «дорого»", () => {
    const rule = { minQuotes: 3, tooExpensiveShareBp: 5_000 };
    const r = rows(orders, rule);
    expect(byStep(r, "plus40").ceiling).toBe(true);
    expect(byStep(r, "base").ceiling).toBe(false);
    expect(ceilingStep(r)).toBe("plus40");
    // Exactly half is not over half.
    const half = applyMove(orders, "#0127", "lost", { refusalReason: "chose_another" });
    expect(byStep(rows(half, rule), "plus40").ceiling).toBe(false);
  });
});
