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
import { matchClashAsShown } from "@/server/payments/clash-shown";
import {
  bookClashAsOther,
  cancelRefund,
  recordRefund,
  RefundError,
} from "@/server/payments/refunds";
import { ReversalError, reversePayment } from "@/server/payments/reverse";
import { appDb, dataSource } from "@/server/repositories";
import { parseReason, parseRefund, type RefundDraft, type RefundErrors } from "./refund-form";

export type MoneyActionStatus =
  | "forbidden"
  | "not_found"
  | "stale"
  | "too_much"
  | "not_refundable"
  | "action"
  | "not_yet"
  | "override_order"
  | "not_cancellable"
  | "not_matched"
  | "bank_pix"
  | "has_refunds"
  | "not_reversible"
  | "pix_paid"
  | "pix_unavailable"
  | "not_matchable"
  | "demo"
  | "signed_out"
  | "error";

export type MoneyActionResult =
  | {
      status: "ok";
      orderNumber: string | null;
      orderStatus: string | null;
      /** «Другие деньги»: false when the bank's refund still does not fit and keeps waiting. */
      booked?: boolean;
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
  })
  .strict();
const targetInput = z
  .object({
    refundableCents: cents,
    paidOn: z.string().max(20),
    onOrder: z.boolean(),
    surplusCents: cents.nullable(),
  })
  .strict();

const statusOf: Record<string, MoneyActionStatus> = {
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  STALE: "stale",
  TOO_MUCH: "too_much",
  NOT_REFUNDABLE: "not_refundable",
  ACTION: "action",
  NOT_YET: "not_yet",
  OVERRIDE_ORDER: "override_order",
  NOT_CANCELLABLE: "not_cancellable",
  NOT_MATCHED: "not_matched",
  BANK_PIX: "bank_pix",
  HAS_REFUNDS: "has_refunds",
  NOT_REVERSIBLE: "not_reversible",
  PIX_PAID: "pix_paid",
  PIX_UNAVAILABLE: "pix_unavailable",
  NOT_MATCHABLE: "not_matchable",
};

type Work = (
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
) => Promise<{ orderNumber: string | null; orderStatus: string | null; booked?: boolean }>;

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
  target: { refundableCents: number; paidOn: string; onOrder: boolean; surplusCents: number | null },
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
  const { value } = parsed;
  return run(async (tx, audit, actorId) => {
    const done = await recordRefund(tx, audit, appPixProvider(), actorId, {
      paymentId: input.data.paymentId,
      amountCents: value.cents,
      method: value.method,
      refundedOn: value.date,
      reason: value.reason,
      orderAction: value.action,
      expectedRefundableCents: input.data.target.refundableCents,
    });
    return { orderNumber: done.orderNumber, orderStatus: done.orderStatus };
  });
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
    return { orderNumber: done.orderNumber, orderStatus: done.orderStatus };
  });
}

/**
 * «Это мой возврат» (S1d-5, S1d-6): the bank's refund `clashId` of `expectedAmountCents` is the
 * money of the refunds `refundIds` the owner typed (one, or several the bank returned as one sum);
 * `wasPix` says they went back by Pix though typed otherwise; `restIsOther` books what they do not
 * cover as the bank's own refund, and `expectedRestCents` is the rest the screen showed (0 without).
 */
export async function matchClashAction(
  clashId: string,
  expectedAmountCents: number,
  refundIds: string[],
  wasPix: boolean,
  restIsOther: boolean,
  expectedRestCents: number,
): Promise<MoneyActionResult> {
  const input = z
    .object({
      clashId: id,
      expectedAmountCents: cents,
      // S1d-6: one typed refund, or several the bank returned as one sum, in the list's order.
      refundIds: z.array(id).min(1).max(20),
      wasPix: z.boolean(),
      restIsOther: z.boolean(),
      expectedRestCents: cents,
    })
    .strict()
    .safeParse({ clashId, expectedAmountCents, refundIds, wasPix, restIsOther, expectedRestCents });
  if (!input.success) return run(null);
  const [first, ...more] = input.data.refundIds;
  return run(async (tx, audit, actorId) => {
    // The rest booked must be the one the screen showed, or nothing is written (`STALE`).
    const done = await matchClashAsShown(
      tx,
      audit,
      actorId,
      {
        clashId: input.data.clashId,
        expectedAmountCents: input.data.expectedAmountCents,
        refundId: first!,
        ...(more.length > 0 && { moreRefundIds: more }),
        wasPix: input.data.wasPix,
        restIsOther: input.data.restIsOther,
      },
      input.data.expectedRestCents,
    );
    // The rest booked as the bank's refund moves the order's money; a match alone does not.
    return { orderNumber: done.orderNumber, orderStatus: done.rest?.orderStatus ?? null };
  });
}

/** «Это другие деньги» (S1d-5): the bank's refund `clashId` is booked as a refund of its own. */
export async function otherMoneyAction(
  clashId: string,
  expectedAmountCents: number,
): Promise<MoneyActionResult> {
  const input = z
    .object({ clashId: id, expectedAmountCents: cents })
    .strict()
    .safeParse({ clashId, expectedAmountCents });
  if (!input.success) return run(null);
  return run(async (tx, audit, actorId) => {
    const done = await bookClashAsOther(tx, audit, appPixProvider(), actorId, input.data);
    return { orderNumber: null, orderStatus: done.orderStatus, booked: done.booked };
  });
}
