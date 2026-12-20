"use server";

/**
 * «Оплата получена» on an order (B-27c-b): the owner records cash, a card on
 * the terminal or a bank transfer the order received. With the database the
 * server checks everything again, withdraws the order's open Pix QR and books
 * the payment with its journal (`recordManualPayment`, docs/BACKEND.md §4.4);
 * in the demo the action answers "demo" and the screen keeps it on this page.
 * Only a status comes back, never another order's data.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { appPixProvider } from "@/server/payments/app-provider";
import { ManualPaymentError, recordManualPayment } from "@/server/payments/manual";
import { appDb, dataSource } from "@/server/repositories";
import type { ManualPaymentDraft, ManualPaymentErrors } from "@/features/finance/manual-payment";

export type OrderPaymentResult =
  | { status: "ok"; orderStatus: "job_scheduled" | "partially_paid" | "paid"; dueCents: number }
  | { status: "invalid"; errors: ManualPaymentErrors }
  | {
      status:
        | "not_found"
        | "not_payable"
        | "stale"
        | "pix_paid"
        | "pix_unavailable"
        | "demo"
        | "signed_out"
        | "forbidden"
        | "error";
    };

const input = z
  .object({
    orderId: z.string().max(64),
    draft: z
      .object({
        method: z.string().max(20),
        amount: z.string().max(40),
        date: z.string().max(20),
        note: z.string().max(600),
      })
      .strict(),
    expectedDueCents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();

const codeStatus = {
  NOT_FOUND: "not_found",
  NOT_PAYABLE: "not_payable",
  STALE: "stale",
  PIX_PAID: "pix_paid",
  PIX_UNAVAILABLE: "pix_unavailable",
  FORBIDDEN: "forbidden",
} as const;

/** Records the payment of `orderId`; `expectedDueCents` is what the screen showed as still due. */
export async function recordOrderPaymentAction(
  orderId: string,
  draft: ManualPaymentDraft,
  expectedDueCents: number,
): Promise<OrderPaymentResult> {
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
  const parsed = input.safeParse({ orderId, draft, expectedDueCents });
  if (!parsed.success) return { status: "error" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const recorded = await withAudit(db, context, (tx, audit) =>
      recordManualPayment(tx, audit, appPixProvider(), viewer.personId, parsed.data),
    );
    return { status: "ok", orderStatus: recorded.orderStatus, dueCents: recorded.dueCents };
  } catch (error) {
    if (error instanceof ManualPaymentError) {
      if (error.code === "INVALID") return { status: "invalid", errors: error.errors };
      return { status: codeStatus[error.code] };
    }
    console.error("[orders] payment record failed:", errorLabel(error));
    return { status: "error" };
  }
}
