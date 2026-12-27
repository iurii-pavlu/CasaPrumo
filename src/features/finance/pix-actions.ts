"use server";

/**
 * Finance → «Pix без заказа» (B-25c): the owner matches a Pix that came
 * without an order to the order it pays. With the database the server checks
 * everything again and links the same payment and income row to the order
 * (`matchUnmatchedPix`, docs/BACKEND.md §4.4); in the demo the action answers
 * "demo" and the screen keeps the match on this page. Only a status comes
 * back, never another order's data.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { appPixProvider } from "@/server/payments/app-provider";
import { matchUnmatchedPix, PixMatchError } from "@/server/payments/match";
import { appDb, dataSource } from "@/server/repositories";

export type PixMatchResult =
  | { status: "ok"; orderStatus: "job_scheduled" | "partially_paid" | "paid"; dueCents: number }
  | {
      status:
        | "not_found"
        | "already_matched"
        | "not_payable"
        | "stale"
        | "too_much"
        | "pix_paid"
        | "pix_unavailable"
        | "refunded"
        | "demo"
        | "signed_out"
        | "forbidden"
        | "error";
    };

const input = z
  .object({
    unmatchedId: z.string().max(64),
    orderId: z.string().max(64),
    expectedDueCents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();

const codeStatus = {
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  ALREADY_MATCHED: "already_matched",
  NOT_PAYABLE: "not_payable",
  STALE: "stale",
  TOO_MUCH: "too_much",
  PIX_PAID: "pix_paid",
  PIX_UNAVAILABLE: "pix_unavailable",
  REFUNDED: "refunded",
} as const;

/** Matches the inbox Pix `unmatchedId` to `orderId`; `expectedDueCents` is what the screen showed as still owed. */
export async function matchPixAction(
  unmatchedId: string,
  orderId: string,
  expectedDueCents: number,
): Promise<PixMatchResult> {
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
  const parsed = input.safeParse({ unmatchedId, orderId, expectedDueCents });
  if (!parsed.success) return { status: "error" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const matched = await withAudit(db, context, (tx, audit) =>
      matchUnmatchedPix(tx, audit, appPixProvider(), viewer.personId, parsed.data),
    );
    return { status: "ok", orderStatus: matched.orderStatus, dueCents: matched.dueCents };
  } catch (error) {
    if (error instanceof PixMatchError) return { status: codeStatus[error.code] };
    console.error("[finance] pix match failed:", errorLabel(error));
    return { status: "error" };
  }
}
