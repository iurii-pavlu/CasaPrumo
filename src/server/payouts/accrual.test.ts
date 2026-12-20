import { describe, expect, it } from "vitest";
import { combinedRateBp, payoutPeriodOf, payoutRulesValue } from "./accrual";

describe("payout period (B-24)", () => {
  it("is the calendar month of the paid day, due on the pay day of the next month", () => {
    expect(payoutPeriodOf("2026-12-17", { payDay: 5 })).toEqual({
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      dueOn: "2027-01-05",
    });
    expect(payoutPeriodOf("2028-02-29", { payDay: 28 })).toEqual({
      periodStart: "2028-02-01",
      periodEnd: "2028-02-29",
      dueOn: "2028-03-28",
    });
  });

  it("moves forward whole months across a year end", () => {
    expect(payoutPeriodOf("2026-11-30", { payDay: 5 }, 2)).toEqual({
      periodStart: "2027-01-01",
      periodEnd: "2027-01-31",
      dueOn: "2027-02-05",
    });
  });
});

describe("combined rate", () => {
  it("multiplies two basis-point shares, rounded half up", () => {
    expect(combinedRateBp(4000, 6000)).toBe(2400);
    expect(combinedRateBp(3333, 5000)).toBe(1667);
    expect(combinedRateBp(10_000, 10_000)).toBe(10_000);
  });
});

describe("payouts.rules setting", () => {
  it("takes a pay day from 1 to 28 and nothing else", () => {
    expect(payoutRulesValue.safeParse({ payDay: 5 }).success).toBe(true);
    expect(payoutRulesValue.safeParse({ payDay: 29 }).success).toBe(false);
    expect(payoutRulesValue.safeParse({ payDay: 5, extra: 1 }).success).toBe(false);
  });
});
