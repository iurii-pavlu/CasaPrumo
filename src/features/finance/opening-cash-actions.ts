"use server";

/**
 * Server action of Finance → «Начальная касса» (B-06d). With the database the
 * owner's confirmed save is stored as the next version of the setting and
 * journalled; in the demo the action answers "demo" and the screen keeps the
 * value on this page only. Only a status and the saved value come back.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { auditContextFromRequest, withAudit } from "@/server/audit";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { errorLabel } from "@/server/auth";
import { OpeningCashError, saveOpeningCash } from "@/server/finance";
import { appDb, dataSource } from "@/server/repositories";
import type { OpeningCashDraft, OpeningCashErrors, OpeningCashMode, OpeningCashValue } from "./opening-cash";

export type OpeningCashActionResult =
  | { status: "ok"; value: OpeningCashValue }
  | { status: "invalid"; errors: OpeningCashErrors }
  | {
      status:
        | "unchanged"
        | "already_set"
        | "not_set"
        | "stale"
        | "not_confirmed"
        | "demo"
        | "signed_out"
        | "forbidden"
        | "error";
    };

// What the form sends: strings only, a bounded size, nothing else.
const requestInput = z
  .object({
    mode: z.enum(["set", "correct"]),
    draft: z
      .object({ amount: z.string().max(40), on: z.string().max(20), reason: z.string().max(600) })
      .strict(),
    confirmed: z.boolean(),
    // The «Было» of the review step, checked against the value in force.
    expected: z
      .object({ cents: z.number().int().safe(), on: z.string().max(20) })
      .strict()
      .nullable(),
  })
  .strict();

const codeStatus = {
  UNCHANGED: "unchanged",
  ALREADY_SET: "already_set",
  NOT_SET: "not_set",
  STALE: "stale",
  NOT_CONFIRMED: "not_confirmed",
  FORBIDDEN: "forbidden",
} as const;

/** Sets the opening cash the first time («set») or corrects it with a reason («correct»). */
export async function saveOpeningCashAction(
  mode: OpeningCashMode,
  draft: OpeningCashDraft,
  confirmed: boolean,
  expected: OpeningCashValue | null,
): Promise<OpeningCashActionResult> {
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

  const input = requestInput.safeParse({ mode, draft, confirmed, expected });
  if (!input.success) return { status: "error" };

  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const saved = await withAudit(db, context, (tx, audit) =>
      saveOpeningCash(tx, audit, viewer.personId, input.data),
    );
    return { status: "ok", value: saved.after };
  } catch (error) {
    if (error instanceof OpeningCashError) {
      if (error.code === "INVALID") return { status: "invalid", errors: error.errors };
      if (error.code in codeStatus) return { status: codeStatus[error.code as keyof typeof codeStatus] };
    }
    console.error("[finance] opening cash save failed:", errorLabel(error));
    return { status: "error" };
  }
}
