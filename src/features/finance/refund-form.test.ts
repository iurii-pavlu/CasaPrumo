import { parseOpeningCashAmount } from "./opening-cash";
import { describe, expect, it } from "vitest";
import {
  allowedActions,
  allowedDecisions,
  decidedAmount,
  decidedOutcome,
  parseDecision,
  startingDecision,
  defaultAction,
  fittingAction,
  parseReason,
  parseRefund,
  reducedAmount,
  type RefundDraft,
  type RefundTarget,
} from "./refund-form";

const target: RefundTarget = {
  refundableCents: 45_000,
  paidOn: "2026-12-10",
  onOrder: true,
  surplusCents: 0,
  orderReceivedCents: 45_000,
  orderFinalCents: 45_000,
};
const draft = (patch: Partial<RefundDraft> = {}): RefundDraft => ({
  amount: "50,00",
  method: "cash",
  date: "2026-12-20",
  reason: "Cliente desistiu",
  action: "await_payment",
  lostReason: "",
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
        lostReason: null,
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
          // A close is a choice the form knows; it still needs the reason the order is lost.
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
        lostReason: "lostReason",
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
    expect(
      defaultAction(
        { ...target, onOrder: false, surplusCents: null, orderReceivedCents: null, orderFinalCents: null },
        100,
      ),
    ).toBe("none");
    expect(parseRefund(draft({ action: "none" }), "2026-12-23", target)).toMatchObject({
      errors: { action: "action" },
    });
    expect(parseRefund(draft({ action: "none" }), "2026-12-23", surplus).ok).toBe(true);
  });

  it("offers a discount while the amount stays above zero and a close only once all the money goes back (S1e-2)", () => {
    expect(allowedActions(target, 5_000)).toEqual(["await_payment", "reduce_amount"]);
    expect(reducedAmount(target, 5_000)).toBe(40_000);
    expect(allowedActions(target, 45_000)).toEqual(["await_payment", "close_order"]);
    expect(allowedActions({ ...target, surplusCents: 5_000, orderReceivedCents: 50_000 }, 5_000)).toEqual([
      "none",
    ]);
    // A client who paid R$ 500,00 of R$ 450,00 keeps R$ 450,00 paid: the amount never goes below it.
    expect(reducedAmount({ ...target, orderReceivedCents: 50_000 }, 0)).toBe(50_000);
    expect(fittingAction(target, 45_000, "reduce_amount")).toBe("await_payment");
    expect(fittingAction(target, 5_000, "reduce_amount")).toBe("reduce_amount");
    expect(parseRefund(draft({ action: "reduce_amount" }), "2026-12-23", target)).toMatchObject({
      ok: true,
      value: { action: "reduce_amount", lostReason: null },
    });
    expect(parseRefund(draft({ action: "close_order" }), "2026-12-23", target)).toMatchObject({
      errors: { action: "action", lostReason: "lostReason" },
    });
    const whole = { amount: "450,00", action: "close_order" };
    expect(parseRefund(draft(whole), "2026-12-23", target)).toMatchObject({
      errors: { lostReason: "lostReason" },
    });
    expect(parseRefund(draft({ ...whole, lostReason: "too_expensive" }), "2026-12-23", target)).toMatchObject(
      {
        ok: true,
        value: { action: "close_order", lostReason: "too_expensive", cents: 45_000 },
      },
    );
  });

  it("keeps the owner's choice while the amount is retyped key by key", () => {
    const chosen = "reduce_amount";
    const seen = ["", "6", "60", "60,", "60,0", "60,00"].map((typed) =>
      fittingAction(target, parseOpeningCashAmount(typed), chosen),
    );
    // On the way it shows what fits ("" and "60," are no amount yet), and ends back on the choice.
    expect(seen.at(-1)).toBe("reduce_amount");
    expect(seen[0]).toBe("await_payment");
  });

  it("folds a reason's spaces and keeps it to 5–300 characters", () => {
    expect(parseReason("  Pago   duas vezes ")).toBe("Pago duas vezes");
    expect(parseReason("erro")).toBeNull();
    expect(parseReason("x".repeat(301))).toBeNull();
  });
});

describe("«Изменить решение» (S1e-2e)", () => {
  const waiting = {
    current: "await_payment" as const,
    paidAgain: false,
    orderStatus: "partially_paid" as const,
    orderReceivedCents: 20_000,
    orderFinalCents: 45_000,
  };

  it("lowers the amount by the refund, never below the money kept, and closes only an order holding nothing", () => {
    expect(allowedDecisions(waiting, 5_000)).toEqual(["reduce_amount"]);
    expect(decidedAmount(waiting, 5_000)).toBe(40_000);
    expect(decidedAmount({ ...waiting, orderReceivedCents: 44_000 }, 5_000)).toBe(44_000);
    expect(allowedDecisions({ ...waiting, orderReceivedCents: 0 }, 45_000)).toEqual(["close_order"]);
    expect(allowedDecisions({ ...waiting, orderReceivedCents: 0 }, 10_000)).toEqual([
      "reduce_amount",
      "close_order",
    ]);
    // A bank refund not decided yet may also just wait.
    // On an order paid again it only records «ждать доплату».
    expect(
      allowedDecisions(
        {
          current: null,
          paidAgain: true,
          orderStatus: "paid",
          orderReceivedCents: 45_000,
          orderFinalCents: 45_000,
        },
        5_000,
      ),
    ).toEqual(["await_payment"]);
    expect(allowedDecisions({ ...waiting, current: null }, 5_000)).toEqual([
      "reduce_amount",
      "await_payment",
    ]);
  });

  it("needs the reason, and the reason the order is lost with a close", () => {
    const closing = { ...waiting, orderReceivedCents: 0 };
    expect(parseDecision({ action: "close_order", lostReason: "", reason: "ok" }, closing, 45_000)).toEqual({
      ok: false,
      errors: { lostReason: "lostReason", reason: "reason" },
    });
    expect(
      parseDecision(
        { action: "close_order", lostReason: "no_reply", reason: "Cliente sumiu" },
        closing,
        45_000,
      ),
    ).toEqual({
      ok: true,
      value: { action: "close_order", lostReason: "no_reply", reason: "Cliente sumiu" },
    });
    expect(
      parseDecision({ action: "await_payment", lostReason: "", reason: "Esperar" }, waiting, 5_000),
    ).toMatchObject({ errors: { action: "action" } });
  });

  it("says what a lower amount does to the order, and never starts on a final choice", () => {
    // 450 paid, 50 back, waiting: lowered to 400 the order holds it, turns paid and accrues.
    const held = { ...waiting, orderReceivedCents: 40_000 };
    expect(decidedOutcome(held, 5_000)).toEqual({ kind: "paid", amountCents: 40_000, dueCents: 0 });
    expect(decidedOutcome(waiting, 5_000)).toEqual({ kind: "waits", amountCents: 40_000, dueCents: 20_000 });
    expect(decidedOutcome({ ...waiting, orderStatus: "job_scheduled" }, 5_000)).toMatchObject({
      kind: "advance",
      dueCents: 20_000,
    });
    expect(startingDecision(waiting, 5_000)).toBe("");
    expect(startingDecision({ ...waiting, current: null }, 5_000)).toBe("await_payment");
  });
});
