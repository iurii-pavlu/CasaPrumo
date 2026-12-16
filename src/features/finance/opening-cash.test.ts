import { describe, expect, it } from "vitest";
import {
  isCalendarDay,
  MAX_OPENING_CASH_CENTS,
  openingCashField,
  parseOpeningCashAmount,
  parseOpeningCashDraft,
} from "./opening-cash";

describe("opening cash form", () => {
  it("reads amounts in centavos, zero and an overdraft included", () => {
    expect(parseOpeningCashAmount("R$ 3.440,00")).toBe(344_000);
    expect(parseOpeningCashAmount("3440")).toBe(344_000);
    expect(parseOpeningCashAmount("3.440")).toBe(344_000);
    expect(parseOpeningCashAmount("0,5")).toBe(50);
    expect(parseOpeningCashAmount("0")).toBe(0);
    expect(parseOpeningCashAmount("-0")).toBe(0);
    expect(parseOpeningCashAmount("-1.250,50")).toBe(-125_050);
    expect(parseOpeningCashAmount("−20")).toBe(-2_000);
    for (const bad of ["", "abc", "1,005", "1.2.3,4", "--5", "1e5", "+5"])
      expect(parseOpeningCashAmount(bad)).toBeNull();
  });

  it("keeps the field and the parser in step", () => {
    for (const cents of [0, 5, 344_000, -125_050])
      expect(parseOpeningCashAmount(openingCashField(cents))).toBe(cents);
    expect(openingCashField(-5)).toBe("-0,05");
  });

  it("knows real calendar days", () => {
    expect(isCalendarDay("2024-02-29")).toBe(true);
    expect(isCalendarDay("2026-02-29")).toBe(false);
    expect(isCalendarDay("2026-13-01")).toBe(false);
    expect(isCalendarDay("26-12-01")).toBe(false);
  });

  it("checks the limits, the day and the correction's reason", () => {
    const today = "2026-12-07";
    expect(parseOpeningCashDraft({ amount: "100", on: "2026-12-07", reason: "" }, today, "set")).toEqual({
      ok: true,
      value: { cents: 10_000, on: "2026-12-07" },
      reason: null,
    });
    expect(parseOpeningCashDraft({ amount: "100", on: "2026-12-08", reason: "" }, today, "set")).toEqual({
      ok: false,
      errors: { on: "future" },
    });
    expect(parseOpeningCashDraft({ amount: "100", on: "2019-12-31", reason: "" }, today, "set")).toEqual({
      ok: false,
      errors: { on: "date" },
    });
    const over = String(MAX_OPENING_CASH_CENTS / 100 + 1);
    expect(parseOpeningCashDraft({ amount: over, on: today, reason: "" }, today, "set")).toEqual({
      ok: false,
      errors: { amount: "range" },
    });
    expect(parseOpeningCashDraft({ amount: "100", on: today, reason: " ok " }, today, "correct")).toEqual({
      ok: false,
      errors: { reason: "reason" },
    });
    expect(
      parseOpeningCashDraft({ amount: "100", on: today, reason: "  Сверка   с банком " }, today, "correct"),
    ).toEqual({ ok: true, value: { cents: 10_000, on: today }, reason: "Сверка с банком" });
  });
});
