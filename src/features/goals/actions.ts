"use server";

/**
 * Goals → the KR check-in sheet (B-28b, docs/BACKEND.md §4.13). With the
 * database the owner's check-in is saved on the server (`recordCheckin`, which
 * checks the person again and takes a bound KR's value from the data); in the
 * demo the action answers "demo" and the screen keeps the check-in on this
 * page, as in Phase A.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { CheckinError, MAX_COMMENT, MAX_KR_VALUE, recordCheckin } from "@/server/goals/checkins";
import { appDb, dataSource } from "@/server/repositories";

export type CheckInActionResult =
  | { status: "ok"; value: number; scoreBp: number; objectiveScoreBp: number | null; bound: boolean }
  | { status: "invalid" | "not_found" | "demo" | "signed_out" | "forbidden" | "error" };

const input = z
  .object({
    krId: z.string().max(64),
    /** The KR's stored unit (count, basis points, centavos, 0/1); null for a bound KR. */
    value: z.int().min(0).max(MAX_KR_VALUE).nullable(),
    confidence: z.int().min(1).max(10),
    comment: z.string().max(MAX_COMMENT + 100),
  })
  .strict();

/** Saves one check-in of the sheet. */
export async function checkInAction(checkIn: z.input<typeof input>): Promise<CheckInActionResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("goals", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  // Without the real sign-in nobody can be named in the journal, so nothing is saved.
  if (!viewer) return { status: "signed_out" };
  const parsed = input.safeParse(checkIn);
  if (!parsed.success) return { status: "invalid" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const saved = await withAudit(db, context, (tx, audit) =>
      recordCheckin(tx, audit, viewer.personId, parsed.data),
    );
    return {
      status: "ok",
      value: saved.value,
      scoreBp: saved.scoreBp,
      objectiveScoreBp: saved.objectiveScoreBp,
      bound: saved.bound,
    };
  } catch (error) {
    if (error instanceof CheckinError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "NOT_FOUND") return { status: "not_found" };
      if (error.code === "INVALID") return { status: "invalid" };
    }
    console.error("[goals] check-in failed:", errorLabel(error));
    return { status: "error" };
  }
}
