import { describe, expect, it } from "vitest";
import { defaultAction, parseReason, parseRefund, type RefundDraft, type RefundTarget } from "./refund-form";

const target: RefundTarget = {
  refundableCents: 45_000,
  paidOn: "2026-12-10",
  onOrder: true,
  surplusCents: 0,
};
const draft = (patch: Partial<RefundDraft> = {}): RefundDraft => ({
  amount: "50,00",
  method: "cash",
  date: "2026-12-20",
  reason: "Cliente desistiu",
  action: "await_payment",
  ...patch,
});

describe("refund form (S1e)", () => {
  it("takes a refund within what the payment holds, on or after its day", () => {
    expect(parseRefund(draft(), "2026-12-23", target)).toEqual({
      ok: true,
      value: {
        cents: 5_000,
        method: "cash",
        date: "2026-12-20",
        reason: "Cliente desistiu",
        action: "await_payment",
      },
    });
    expect(parseRefund(draft({ date: "2026-12-10", method: "pix" }), "2026-12-23", target).ok).toBe(true);
  });

  it("names each wrong field", () => {
    expect(
      parseRefund(
        draft({
          amount: "450,01",
          method: "boleto",
          date: "2026-12-09",
          reason: "erro",
          action: "close_order",
        }),
        "2026-12-23",
        target,
      ),
    ).toEqual({
      ok: false,
      errors: {
        amount: "tooMuch",
        method: "method",
        date: "beforePayment",
        reason: "reason",
        action: "action",
      },
    });
    expect(parseRefund(draft({ amount: "0" }), "2026-12-23", target)).toMatchObject({
      errors: { amount: "amount" },
    });
    expect(parseRefund(draft({ date: "2026-12-24" }), "2026-12-23", target)).toMatchObject({
      errors: { date: "future" },
    });
    expect(parseRefund(draft({ date: "2026-02-31" }), "2026-12-23", target)).toMatchObject({
      errors: { date: "date" },
    });
  });

  it("asks «ничего» only where the order keeps its amount, and always for a Pix with no order", () => {
    const surplus = { ...target, surplusCents: 5_000 };
    expect(defaultAction(surplus, 5_000)).toBe("none");
    expect(defaultAction(surplus, 5_001)).toBe("await_payment");
    expect(defaultAction({ ...target, onOrder: false, surplusCents: null }, 100)).toBe("none");
    expect(parseRefund(draft({ action: "none" }), "2026-12-23", target)).toMatchObject({
      errors: { action: "action" },
    });
    expect(parseRefund(draft({ action: "none" }), "2026-12-23", surplus).ok).toBe(true);
  });

  it("folds a reason's spaces and keeps it to 5–300 characters", () => {
    expect(parseReason("  Pago   duas vezes ")).toBe("Pago duas vezes");
    expect(parseReason("erro")).toBeNull();
    expect(parseReason("x".repeat(301))).toBeNull();
  });
});
