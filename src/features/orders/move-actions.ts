"use server";

/**
 * Pipeline moves (B-14): with the database a move on the board or in the
 * client panel is saved on the server, which checks everything again and
 * writes the journal (`moveOrder`, docs/BACKEND.md §4.12); in the demo the
 * action answers "demo" and the screen keeps the move on this page. Only a
 * status comes back, never another order's data or its money.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { MoveError, moveOrder, type MoveErrorCode } from "@/server/orders/moves";
import { appPixProvider } from "@/server/payments/app-provider";
import { appDb, dataSource } from "@/server/repositories";
import type { OrderStatus } from "@/demo/types";
import type { MoveDraft, MoveErrors } from "./move-form";

export type MoveErrorStatus =
  | "not_found"
  | "stale"
  | "not_allowed"
  | "owner_only"
  | "no_amount"
  | "has_payments"
  | "job_in_progress"
  | "money_owed"
  | "override_required"
  | "pix_paid"
  | "pix_unavailable"
  | "refund_decision";

export type MoveOrderResult =
  | { status: "ok"; to: OrderStatus; overridden: boolean }
  | { status: "invalid"; errors: MoveErrors }
  | { status: MoveErrorStatus | "demo" | "signed_out" | "forbidden" | "error" };

const input = z
  .object({
    orderNumber: z.string().max(12),
    draft: z
      .object({
        from: z.string().max(30),
        to: z.string().max(30),
        refusalReason: z.string().max(40).optional(),
        overrideReason: z.string().max(600).optional(),
      })
      .strict(),
  })
  .strict();

const codeStatus: Record<Exclude<MoveErrorCode, "INVALID">, MoveErrorStatus | "forbidden"> = {
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  STALE: "stale",
  NOT_ALLOWED: "not_allowed",
  OWNER_ONLY: "owner_only",
  NO_AMOUNT: "no_amount",
  HAS_PAYMENTS: "has_payments",
  JOB_IN_PROGRESS: "job_in_progress",
  MONEY_OWED: "money_owed",
  OVERRIDE_REQUIRED: "override_required",
  PIX_PAID: "pix_paid",
  PIX_UNAVAILABLE: "pix_unavailable",
  REFUND_DECISION: "refund_decision",
};

/** Moves order `orderNumber` («#0142») from the column the screen showed to another. */
export async function moveOrderAction(orderNumber: string, draft: MoveDraft): Promise<MoveOrderResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("orders", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };
  const parsed = input.safeParse({ orderNumber, draft });
  if (!parsed.success) return { status: "error" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const moved = await withAudit(db, context, (tx, audit) =>
      moveOrder(tx, audit, appPixProvider(), viewer.personId, parsed.data),
    );
    return { status: "ok", to: moved.status, overridden: moved.overridden };
  } catch (error) {
    if (error instanceof MoveError) {
      if (error.code === "INVALID") return { status: "invalid", errors: error.errors };
      return { status: codeStatus[error.code] };
    }
    console.error("[orders] move failed:", errorLabel(error));
    return { status: "error" };
  }
}
