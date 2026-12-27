"use server";

/**
 * Finance → Выплаты (B-47 B2b): the owner sets an installer's pay model, pays
 * an installer's month and undoes a payout. With the database the server checks
 * everything again (`src/server/payouts/payouts.ts`, docs/BACKEND.md §4.4); in
 * the demo the action answers "demo" and the screen keeps the change on this
 * page. Only a status comes back.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import {
  accrueLateInstallerPay,
  payInstallerPayout,
  PayoutError,
  setPayModel,
  undoInstallerPayout,
  type PayoutErrorCode,
} from "@/server/payouts/payouts";
import {
  OverpaymentError,
  waiveOverpayment,
  withholdOverpayment,
  type OverpaymentErrorCode,
} from "@/server/payments/overpayments";
import { appDb, dataSource } from "@/server/repositories";

export type PayoutActionResult = {
  status:
    | "ok"
    | "forbidden"
    | "not_found"
    | "invalid"
    | "in_use"
    | "not_due"
    | "stale"
    | "nothing_to_pay"
    | "already_accrued"
    | "no_model"
    | "monthly_pay"
    | "given_back_paid"
    | "given_back_short"
    | "not_open"
    | "payout_too_small"
    | "demo"
    | "signed_out"
    | "error";
};

const codeStatus: Record<PayoutErrorCode, PayoutActionResult["status"]> = {
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  INVALID: "invalid",
  IN_USE: "in_use",
  NOT_DUE: "not_due",
  STALE: "stale",
  NOTHING_TO_PAY: "nothing_to_pay",
  ALREADY_ACCRUED: "already_accrued",
  NO_MODEL: "no_model",
  MONTHLY_PAY: "monthly_pay",
  GIVEN_BACK_PAID: "given_back_paid",
  GIVEN_BACK_SHORT: "given_back_short",
};

const overpaymentStatus: Record<OverpaymentErrorCode, PayoutActionResult["status"]> = {
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  INVALID: "invalid",
  STALE: "stale",
  NOT_OPEN: "not_open",
  PAYOUT_TOO_SMALL: "payout_too_small",
};

const id = z.string().max(64);
const day = z.string().max(10);
const cents = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** Runs `work` as the signed-in owner (Finance edit, then the service checks the owner again). */
async function asOwner(
  work: (viewer: {
    personId: string;
  }) => (db: Awaited<ReturnType<typeof appDb>>, context: Parameters<typeof withAudit>[1]) => Promise<unknown>,
): Promise<PayoutActionResult> {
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
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    await work(viewer)(db, context);
    return { status: "ok" };
  } catch (error) {
    if (error instanceof PayoutError) return { status: codeStatus[error.code] };
    if (error instanceof OverpaymentError) return { status: overpaymentStatus[error.code] };
    console.error("[finance] payout failed:", errorLabel(error));
    return { status: "error" };
  }
}

/** Sets `userId`'s share of each paid job (basis points) from `effectiveFrom`. */
export async function setPayModelAction(
  userId: string,
  shareBp: number,
  effectiveFrom: string,
): Promise<PayoutActionResult> {
  const parsed = z
    .object({ userId: id, shareBp: cents, effectiveFrom: day })
    .strict()
    .safeParse({ userId, shareBp, effectiveFrom });
  if (!parsed.success) return { status: "invalid" };
  return asOwner(
    (viewer) => (db, context) =>
      withAudit(db, context, (tx, audit) => setPayModel(tx, audit, viewer.personId, parsed.data)),
  );
}

/** Pays the payout `payoutId`; `expectedAmountCents` is what the screen showed. */
export async function payInstallerPayoutAction(
  payoutId: string,
  expectedAmountCents: number,
  method: string,
  paidOn: string,
): Promise<PayoutActionResult> {
  const parsed = z
    .object({ payoutId: id, expectedAmountCents: cents, method: z.string().max(16), paidOn: day })
    .strict()
    .safeParse({ payoutId, expectedAmountCents, method, paidOn });
  if (!parsed.success) return { status: "invalid" };
  return asOwner(
    (viewer) => (db, context) =>
      withAudit(db, context, (tx, audit) => payInstallerPayout(tx, audit, viewer.personId, parsed.data)),
  );
}

/** Undoes the paid payout `payoutId` with the owner's reason. */
export async function undoInstallerPayoutAction(
  payoutId: string,
  reason: string,
): Promise<PayoutActionResult> {
  const parsed = z
    .object({ payoutId: id, reason: z.string().max(400) })
    .strict()
    .safeParse({ payoutId, reason });
  if (!parsed.success) return { status: "invalid" };
  return asOwner(
    (viewer) => (db, context) =>
      withAudit(db, context, (tx, audit) => undoInstallerPayout(tx, audit, viewer.personId, parsed.data)),
  );
}

/**
 * Accrues `userId`'s pay for the paid order `orderId` that got none before the
 * person had a pay model (the owner's decision of 22/12/2026: one order at a
 * time, by hand); `expectedAmountCents` is what the screen showed.
 */
export async function accrueLateInstallerPayAction(
  orderId: string,
  userId: string,
  expectedAmountCents: number,
): Promise<PayoutActionResult> {
  const parsed = z
    .object({ orderId: id, userId: id, expectedAmountCents: cents })
    .strict()
    .safeParse({ orderId, userId, expectedAmountCents });
  if (!parsed.success) return { status: "invalid" };
  return asOwner(
    (viewer) => (db, context) =>
      withAudit(db, context, (tx, audit) => accrueLateInstallerPay(tx, audit, viewer.personId, parsed.data)),
  );
}

/**
 * S1e-2f: the owner's decision on the open overpayment `overpaymentId` (`withholdOverpayment` /
 * `waiveOverpayment`): withheld from the installer's next payout that holds it, or from the
 * partner by a correction, or waived. `expectedAmountCents` is what the screen showed.
 */
export async function decideOverpaymentAction(
  overpaymentId: string,
  decision: "withhold" | "waive",
  expectedAmountCents: number,
  reason: string,
): Promise<PayoutActionResult> {
  const parsed = z
    .object({
      overpaymentId: id,
      decision: z.enum(["withhold", "waive"]),
      expectedAmountCents: cents,
      reason: z.string().max(400),
    })
    .strict()
    .safeParse({ overpaymentId, decision, expectedAmountCents, reason });
  if (!parsed.success) return { status: "invalid" };
  const { decision: which, ...request } = parsed.data;
  const decide = which === "withhold" ? withholdOverpayment : waiveOverpayment;
  return asOwner(
    (viewer) => (db, context) =>
      withAudit(db, context, (tx, audit) => decide(tx, audit, viewer.personId, request)),
  );
}
