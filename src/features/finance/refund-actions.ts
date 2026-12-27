"use server";

/**
 * Server actions of S1e (the owner's rules of 22/12/2026, docs/plans/s1-refunds.md),
 * on Finance → Операции: «Возврат клиенту» on a payment's income row
 * (`recordRefund`), «Отменить запись» for a payment recorded by mistake
 * (`reversePayment`) and «Отменить возврат» on a refund's minus line
 * (`cancelRefund`). Only with the database and only for the active owner (the
 * services check again); the screen offers them nowhere else. Only a status
 * comes back, never another row.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { appPixProvider } from "@/server/payments/app-provider";
import { previewRefund, type SharePreview } from "@/server/payments/refund-preview";
import {
  cancelRefund,
  decideRefund,
  recordRefund,
  RefundError,
  type RefundRequest,
} from "@/server/payments/refunds";
import { ReversalError, reversePayment } from "@/server/payments/reverse";
import { appDb, dataSource } from "@/server/repositories";
import {
  decidedAmount,
  parseDecision,
  parseReason,
  parseRefund,
  reducedAmount,
  type RefundDraft,
  type RefundErrors,
  type RefundTarget,
  type RefundValue,
  type DecideDraft,
  type DecideErrors,
  type DecideTarget,
} from "./refund-form";

export type MoneyActionStatus =
  | "forbidden"
  | "not_found"
  | "stale"
  | "too_much"
  | "not_refundable"
  | "action"
  | "override_order"
  | "job_in_progress"
  | "partner_below_zero"
  | "team_row_missing"
  | "not_cancellable"
  | "not_matched"
  | "bank_pix"
  | "has_refunds"
  | "not_reversible"
  | "pix_paid"
  | "pix_unavailable"
  | "not_decidable"
  | "demo"
  | "signed_out"
  | "error";

export type MoneyActionResult =
  | {
      status: "ok";
      orderNumber: string | null;
      orderStatus: string | null;
      /** «Отменить возврат» re-read the bank's refunds of the Pix (S1d-2). */
      clash?: { bankAnswered: boolean; booked: number; bookedCents: number; stillWaiting: number } | null;
    }
  | { status: "invalid"; errors: RefundErrors }
  | { status: MoneyActionStatus };

const id = z.string().max(64);
const cents = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const text = z.string().max(600);
const draftInput = z
  .object({
    amount: z.string().max(40),
    method: z.string().max(20),
    date: z.string().max(20),
    reason: text,
    action: z.string().max(20),
    lostReason: z.string().max(40),
  })
  .strict();
const targetInput = z
  .object({
    refundableCents: cents,
    paidOn: z.string().max(20),
    onOrder: z.boolean(),
    surplusCents: cents.nullable(),
    orderReceivedCents: cents.nullable(),
    orderFinalCents: cents.nullable(),
  })
  .strict();

const statusOf: Record<string, MoneyActionStatus> = {
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  STALE: "stale",
  TOO_MUCH: "too_much",
  NOT_REFUNDABLE: "not_refundable",
  ACTION: "action",
  OVERRIDE_ORDER: "override_order",
  JOB_IN_PROGRESS: "job_in_progress",
  PARTNER_BELOW_ZERO: "partner_below_zero",
  // Paid-out shares no longer stop a refund (S1c-4): only an installer with pay on the order and
  // no row in its team is refused with this code now.
  PAID_SHARES: "team_row_missing",
  NOT_CANCELLABLE: "not_cancellable",
  NOT_MATCHED: "not_matched",
  BANK_PIX: "bank_pix",
  HAS_REFUNDS: "has_refunds",
  NOT_REVERSIBLE: "not_reversible",
  PIX_PAID: "pix_paid",
  PIX_UNAVAILABLE: "pix_unavailable",
  NOT_DECIDABLE: "not_decidable",
};

type Work = (
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
) => Promise<Omit<Extract<MoneyActionResult, { status: "ok" }>, "status">>;

/** Checks the person, then runs `work` in one journalled transaction and maps its refusals. */
async function run(work: Work | null): Promise<MoneyActionResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("finance", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };
  if (!work) return { status: "error" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const done = await withAudit(db, context, (tx, audit) => work(tx, audit, viewer.personId));
    return { status: "ok", ...done };
  } catch (error) {
    if (error instanceof RefundError || error instanceof ReversalError) {
      // INVALID: the screen checked the form, so the payment's own figures moved under it.
      if (error.code === "INVALID") return { status: "stale" };
      const status = statusOf[error.code];
      if (status) return { status };
    }
    console.error("[finance] payment action failed:", errorLabel(error));
    return { status: "error" };
  }
}

/**
 * «Возврат клиенту» from the payment `paymentId`. `target` is what the screen
 * showed of the payment (the most it holds, its day, its order's surplus): the
 * form is checked against it here too, and the service checks the money again.
 */
export async function recordRefundAction(
  paymentId: string,
  target: RefundTarget,
  draft: RefundDraft,
  today: string,
): Promise<MoneyActionResult> {
  const input = z
    .object({ paymentId: id, target: targetInput, draft: draftInput, today: z.string().max(20) })
    .strict()
    .safeParse({ paymentId, target, draft, today });
  if (!input.success) return run(null);
  const parsed = parseRefund(input.data.draft, input.data.today, input.data.target);
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
  const request = requestOf(input.data.paymentId, input.data.target, parsed.value);
  return run(async (tx, audit, actorId) => {
    const done = await recordRefund(tx, audit, appPixProvider(), actorId, request);
    return { orderNumber: done.orderNumber, orderStatus: done.orderStatus };
  });
}

/** The service's request from the parsed form and what the screen showed. */
function requestOf(paymentId: string, target: RefundTarget, value: RefundValue): RefundRequest {
  return {
    paymentId,
    amountCents: value.cents,
    method: value.method,
    refundedOn: value.date,
    reason: value.reason,
    orderAction: value.action,
    ...(value.lostReason ? { lostReason: value.lostReason } : {}),
    // The new amount as the form worked it out from what the screen showed (`reducedAmount`).
    ...(value.action === "reduce_amount"
      ? { expectedReducedFinalCents: reducedAmount(target, value.cents) ?? -1 }
      : {}),
    expectedRefundableCents: target.refundableCents,
  };
}

export type SharesPreviewResult =
  | { status: "ok"; shares: SharePreview[] }
  | { status: "invalid"; errors: RefundErrors }
  | { status: MoneyActionStatus };

/**
 * S1e-2b: before the owner confirms «Уменьшить сумму» or «Закрыть заказ», the order's shares now,
 * after and already paid, from `recordRefund` itself run and rolled back (`previewRefund`).
 */
export async function previewRefundAction(
  paymentId: string,
  target: RefundTarget,
  draft: RefundDraft,
  today: string,
): Promise<SharesPreviewResult> {
  const input = z
    .object({ paymentId: id, target: targetInput, draft: draftInput, today: z.string().max(20) })
    .strict()
    .safeParse({ paymentId, target, draft, today });
  if (!input.success) return { status: "error" };
  // The reason and the reason the order is lost change no figure: stood in for until typed.
  const draftIn = input.data.draft;
  const stand = {
    ...draftIn,
    reason: parseReason(draftIn.reason) ? draftIn.reason : "prévia",
    lostReason: draftIn.lostReason || "too_expensive",
  };
  const parsed = parseRefund(stand, input.data.today, input.data.target);
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
  if (parsed.value.action !== "reduce_amount" && parsed.value.action !== "close_order")
    return { status: "ok", shares: [] };
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("finance", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  const request = requestOf(input.data.paymentId, input.data.target, parsed.value);
  try {
    const db = await appDb();
    // Nothing is kept: `previewRefund` rolls its own savepoint back, and this transaction writes nothing else.
    const shares = await db.transaction((tx) => previewRefund(tx, viewer.personId, request));
    return { status: "ok", shares };
  } catch (error) {
    if (error instanceof RefundError) {
      if (error.code === "INVALID") return { status: "stale" };
      const status = statusOf[error.code];
      if (status) return { status };
    }
    console.error("[finance] refund preview failed:", errorLabel(error));
    return { status: "error" };
  }
}

/** «Отменить запись»: the payment `paymentId` of `expectedAmountCents` was recorded by mistake. */
export async function reversePaymentAction(
  paymentId: string,
  expectedAmountCents: number,
  reason: string,
): Promise<MoneyActionResult> {
  const input = z
    .object({ paymentId: id, expectedAmountCents: cents, reason: text })
    .strict()
    .safeParse({ paymentId, expectedAmountCents, reason });
  if (!input.success) return run(null);
  const clean = parseReason(input.data.reason);
  if (clean === null) return { status: "invalid", errors: { reason: "reason" } };
  return run(async (tx, audit, actorId) => {
    const done = await reversePayment(tx, audit, appPixProvider(), actorId, {
      paymentId: input.data.paymentId,
      reason: clean,
      expectedAmountCents: input.data.expectedAmountCents,
    });
    return { orderNumber: done.orderNumber, orderStatus: done.orderStatus };
  });
}

/** «Отменить возврат»: the refund `refundId` of `expectedAmountCents` was typed by mistake. */
export async function cancelRefundAction(
  refundId: string,
  expectedAmountCents: number,
  reason: string,
): Promise<MoneyActionResult> {
  const input = z
    .object({ refundId: id, expectedAmountCents: cents, reason: text })
    .strict()
    .safeParse({ refundId, expectedAmountCents, reason });
  if (!input.success) return run(null);
  const clean = parseReason(input.data.reason);
  if (clean === null) return { status: "invalid", errors: { reason: "reason" } };
  return run(async (tx, audit, actorId) => {
    const done = await cancelRefund(tx, audit, appPixProvider(), actorId, {
      refundId: input.data.refundId,
      reason: clean,
      expectedAmountCents: input.data.expectedAmountCents,
    });
    const clash = done.clash
      ? {
          bankAnswered: done.clash.bankAnswered,
          booked: done.clash.booked,
          bookedCents: done.clash.bookedCents,
          stillWaiting: done.clash.stillWaiting,
        }
      : null;
    return { orderNumber: done.orderNumber, orderStatus: done.orderStatus, clash };
  });
}

export type DecideActionResult = MoneyActionResult | { status: "invalid_decision"; errors: DecideErrors };

/**
 * «Изменить решение» (S1e-2e): the refund `refundId` of `refundCents`, whose order still waits for
 * its money, is decided again (`decideRefund`). `target` is what the screen showed: the decision
 * it read and the order's money and amount, so a lower amount is the one shown or `STALE`.
 */
export async function decideRefundAction(
  refundId: string,
  refundCents: number,
  target: DecideTarget,
  draft: DecideDraft,
): Promise<DecideActionResult> {
  const input = z
    .object({
      refundId: id,
      refundCents: cents,
      target: z
        .object({
          current: z.enum(["await_payment"]).nullable(),
          paidAgain: z.boolean(),
          orderStatus: z.enum(["job_scheduled", "awaiting_payment", "partially_paid", "paid"]),
          orderReceivedCents: cents,
          orderFinalCents: cents,
        })
        .strict(),
      draft: z.object({ action: z.string().max(20), lostReason: z.string().max(40), reason: text }).strict(),
    })
    .strict()
    .safeParse({ refundId, refundCents, target, draft });
  if (!input.success) return run(null);
  const parsed = parseDecision(input.data.draft, input.data.target, input.data.refundCents);
  if (!parsed.ok) return { status: "invalid_decision", errors: parsed.errors };
  const { value } = parsed;
  return run(async (tx, audit, actorId) => {
    const done = await decideRefund(tx, audit, appPixProvider(), actorId, {
      refundId: input.data.refundId,
      orderAction: value.action,
      ...(value.lostReason ? { lostReason: value.lostReason } : {}),
      reason: value.reason,
      expectedOrderAction: input.data.target.current,
      ...(value.action === "reduce_amount"
        ? { expectedReducedFinalCents: decidedAmount(input.data.target, input.data.refundCents) }
        : {}),
    });
    return { orderNumber: done.orderNumber, orderStatus: done.orderStatus };
  });
}
