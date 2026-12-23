/**
 * «Возврат клиенту» and the cancels of S1e (the owner's rules of 22/12/2026,
 * docs/plans/s1-refunds.md): the form's checks, pure and shared by the screen
 * and the server action. The server parses again and checks the money itself
 * (`recordRefund`, `cancelRefund`, `reversePayment`); these checks only spare
 * the owner a round trip.
 *
 * - Method: cash, card, transfer, or an ordinary Pix sent from the bank app.
 * - Amount in whole centavos, above zero and at most what the payment still
 *   holds (its amount less its live refunds).
 * - The day: a real São Paulo day, not before the payment's day, not after today.
 * - A reason of 5–300 characters (spaces folded), kept in the journal.
 * - The order's action: «ждать доплату» (the order waits for the money again)
 *   or «ничего» (the order still holds its amount after the refund, or the Pix
 *   has no order). Reducing the amount and closing the order come with S1b-2b.
 */
import { isCalendarDay, parseOpeningCashAmount } from "./opening-cash";

export const refundMethods = ["cash", "card", "transfer", "pix"] as const;
export type RefundMethod = (typeof refundMethods)[number];
export const refundActions = ["await_payment", "none"] as const;
export type RefundFormAction = (typeof refundActions)[number];

export const REASON_MIN = 5;
export const REASON_MAX = 300;

/** What the form sends: strings only. */
export interface RefundDraft {
  amount: string;
  method: string;
  date: string;
  reason: string;
  action: string;
}

export interface RefundValue {
  cents: number;
  method: RefundMethod;
  date: string;
  reason: string;
  action: RefundFormAction;
}

export type RefundField = "amount" | "method" | "date" | "reason" | "action";
export type RefundErrors = Partial<
  Record<
    RefundField,
    "amount" | "tooMuch" | "method" | "date" | "beforePayment" | "future" | "reason" | "action"
  >
>;

export type RefundParse = { ok: true; value: RefundValue } | { ok: false; errors: RefundErrors };

/** The payment the form gives money back from, as the screen showed it. */
export interface RefundTarget {
  refundableCents: number;
  /** São Paulo day the payment came in. */
  paidOn: string;
  onOrder: boolean;
  /** The order's received money above its amount (0 or more); null with no order. */
  surplusCents: number | null;
}

/** A reason with its spaces folded, or null when it is too short or too long. */
export function parseReason(input: string): string | null {
  const clean = input.replace(/\s+/g, " ").trim();
  return clean.length >= REASON_MIN && clean.length <= REASON_MAX ? clean : null;
}

/** The action that fits an amount: «ничего» when the order keeps its amount (or there is no order). */
export function defaultAction(target: RefundTarget, cents: number | null): RefundFormAction {
  if (!target.onOrder) return "none";
  return cents !== null && cents <= (target.surplusCents ?? 0) ? "none" : "await_payment";
}

/** Checks the form against `today` (São Paulo) and the payment it is for. */
export function parseRefund(draft: RefundDraft, today: string, target: RefundTarget): RefundParse {
  const errors: RefundErrors = {};
  const cents = parseOpeningCashAmount(draft.amount);
  if (cents === null || cents <= 0) errors.amount = "amount";
  else if (cents > target.refundableCents) errors.amount = "tooMuch";

  if (!(refundMethods as readonly string[]).includes(draft.method)) errors.method = "method";

  const date = draft.date.trim();
  if (!isCalendarDay(date)) errors.date = "date";
  else if (date > today) errors.date = "future";
  else if (date < target.paidOn) errors.date = "beforePayment";

  const reason = parseReason(draft.reason);
  if (reason === null) errors.reason = "reason";

  const action = draft.action as RefundFormAction;
  if (!(refundActions as readonly string[]).includes(action)) errors.action = "action";
  else if (
    cents !== null &&
    cents > 0 &&
    errors.amount === undefined &&
    action !== defaultAction(target, cents)
  )
    errors.action = "action";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { cents: cents!, method: draft.method as RefundMethod, date, reason: reason!, action },
  };
}
