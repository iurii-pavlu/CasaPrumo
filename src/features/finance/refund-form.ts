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
 * - The order's action (`allowedActions`): «ничего» only where the order still
 *   holds its amount after the refund (or the Pix has no order); otherwise
 *   «ждать доплату», «уменьшить сумму» while the new amount stays above zero,
 *   and «закрыть заказ» once all of its money is back, with the reason it is
 *   lost (S1e-2).
 */
import { refusalReasons, type RefusalReason } from "@/demo/orders-board";
import { isCalendarDay, parseOpeningCashAmount } from "./opening-cash";

export const refundMethods = ["cash", "card", "transfer", "pix"] as const;
export type RefundMethod = (typeof refundMethods)[number];
export const refundActions = ["await_payment", "reduce_amount", "close_order", "none"] as const;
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
  /** With «закрыть заказ»: why the order is lost, as on the board; "" otherwise. */
  lostReason: string;
}

export interface RefundValue {
  cents: number;
  method: RefundMethod;
  date: string;
  reason: string;
  action: RefundFormAction;
  lostReason: RefusalReason | null;
}

export type RefundField = "amount" | "method" | "date" | "reason" | "action" | "lostReason";
export type RefundErrors = Partial<
  Record<
    RefundField,
    "amount" | "tooMuch" | "method" | "date" | "beforePayment" | "future" | "reason" | "action" | "lostReason"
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
  /** The money the order holds now, this payment included; null with no order. */
  orderReceivedCents: number | null;
  /** The order's amount; null with no order. */
  orderFinalCents: number | null;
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

/** The order's amount after «уменьшить сумму», as the server works it out (never below what it keeps). */
export function reducedAmount(target: RefundTarget, cents: number): number | null {
  if (target.orderReceivedCents === null || target.orderFinalCents === null) return null;
  return Math.max(target.orderFinalCents - cents, target.orderReceivedCents - cents);
}

/** The choices the server takes for this amount (`recordRefund`), in the order the form shows them. */
export function allowedActions(target: RefundTarget, cents: number | null): RefundFormAction[] {
  if (defaultAction(target, cents) === "none") return ["none"];
  const actions: RefundFormAction[] = ["await_payment"];
  if (cents === null || cents <= 0) return actions;
  const lower = reducedAmount(target, cents);
  if (lower !== null && lower > 0) actions.push("reduce_amount");
  if (target.orderReceivedCents !== null && target.orderReceivedCents - cents === 0)
    actions.push("close_order");
  return actions;
}

/** The choice to keep when the amount changes: the same one while it still fits, else the first. */
export function fittingAction(target: RefundTarget, cents: number | null, current: string): RefundFormAction {
  const allowed = allowedActions(target, cents);
  return (allowed as string[]).includes(current) ? (current as RefundFormAction) : allowed[0]!;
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
    !allowedActions(target, cents).includes(action)
  )
    errors.action = "action";

  const lostReason =
    action === "close_order" && (refusalReasons as readonly string[]).includes(draft.lostReason)
      ? (draft.lostReason as RefusalReason)
      : null;
  if (action === "close_order" && lostReason === null) errors.lostReason = "lostReason";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { cents: cents!, method: draft.method as RefundMethod, date, reason: reason!, action, lostReason },
  };
}

/**
 * «Изменить решение» (S1e-2e, `decideRefund`): a refund whose order still waits for its money,
 * decided «ждать доплату» (or a bank refund not decided yet), lowers the order's amount by the
 * refund or closes it; a bank refund not decided yet may also just wait.
 */
export const decideActions = ["reduce_amount", "close_order", "await_payment"] as const;
export type DecideAction = (typeof decideActions)[number];

/** The waiting order as the screen showed it. */
export interface DecideTarget {
  /** «ждать доплату», or null for a bank refund not decided yet. */
  current: "await_payment" | null;
  /** A bank refund not decided yet on an order paid again: it only records «ждать доплату». */
  paidAgain: boolean;
  orderStatus: "job_scheduled" | "awaiting_payment" | "partially_paid" | "paid";
  orderReceivedCents: number;
  orderFinalCents: number;
}

/**
 * What «уменьшить сумму» does to the order, as `decideRefund` and the order's state rule do it: a
 * job not done yet stays scheduled (`advance`, with what it still waits for); a job done turns paid
 * when the money already holds the new amount, which accrues the installer's pay and the partner's
 * commission on it (`paid`); otherwise it keeps waiting for the rest (`waits`).
 */
export function decidedOutcome(
  target: DecideTarget,
  refundCents: number,
): { kind: "paid" | "waits" | "advance"; amountCents: number; dueCents: number } {
  const amountCents = decidedAmount(target, refundCents);
  const dueCents = Math.max(0, amountCents - target.orderReceivedCents);
  const kind = target.orderStatus === "job_scheduled" ? "advance" : dueCents === 0 ? "paid" : "waits";
  return { kind, amountCents, dueCents };
}

/**
 * The choice the form starts with: «ждать доплату» for a bank refund not decided yet, else none,
 * so a final decision is never picked for the owner.
 */
export function startingDecision(target: DecideTarget, refundCents: number): DecideAction | "" {
  return allowedDecisions(target, refundCents).includes("await_payment") ? "await_payment" : "";
}

/** The order's amount after «уменьшить сумму», as `decideRefund` works it out. */
export function decidedAmount(target: DecideTarget, refundCents: number): number {
  return Math.max(target.orderFinalCents - refundCents, target.orderReceivedCents);
}

/** The choices `decideRefund` takes for this refund, in the order the form shows them. */
export function allowedDecisions(target: DecideTarget, refundCents: number): DecideAction[] {
  if (target.paidAgain) return target.current === null ? ["await_payment"] : [];
  const actions: DecideAction[] = [];
  if (decidedAmount(target, refundCents) > 0) actions.push("reduce_amount");
  if (target.orderReceivedCents === 0) actions.push("close_order");
  if (target.current === null) actions.push("await_payment");
  return actions;
}

export interface DecideDraft {
  action: string;
  lostReason: string;
  reason: string;
}

export type DecideErrors = Partial<
  Record<"action" | "lostReason" | "reason", "action" | "lostReason" | "reason">
>;

export type DecideParse =
  | { ok: true; value: { action: DecideAction; lostReason: RefusalReason | null; reason: string } }
  | { ok: false; errors: DecideErrors };

/** Checks «Изменить решение» against the refund and its waiting order. */
export function parseDecision(draft: DecideDraft, target: DecideTarget, refundCents: number): DecideParse {
  const errors: DecideErrors = {};
  const action = draft.action as DecideAction;
  if (!allowedDecisions(target, refundCents).includes(action)) errors.action = "action";
  const lostReason =
    action === "close_order" && (refusalReasons as readonly string[]).includes(draft.lostReason)
      ? (draft.lostReason as RefusalReason)
      : null;
  if (action === "close_order" && lostReason === null) errors.lostReason = "lostReason";
  const reason = parseReason(draft.reason);
  if (reason === null) errors.reason = "reason";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { action, lostReason, reason: reason! } };
}
