"use server";

/**
 * Server actions of Orders → Кейсы (B-20): open a case, journal the WhatsApp
 * answer, close it. With the database the server checks the person and the
 * form again and writes the case with its journal entry; in the demo the
 * actions answer "demo" and the screen keeps the change on this page. Only a
 * status (and the case's id, version and state) comes back.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { answerCase, CaseError, openCase, resolveCase, type SavedCase } from "@/server/cases/service";
import { appDb, dataSource } from "@/server/repositories";
import type { CaseErrors, OpenCaseDraft } from "./case-form";

export type CaseActionResult =
  | { status: "ok"; saved: SavedCase }
  | { status: "invalid"; errors: CaseErrors }
  | {
      status:
        | "not_found"
        | "not_eligible"
        | "already_open"
        | "already_resolved"
        | "stale"
        | "settings_invalid"
        | "demo"
        | "signed_out"
        | "forbidden"
        | "error";
    };

const codeStatus = {
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  NOT_ELIGIBLE: "not_eligible",
  ALREADY_OPEN: "already_open",
  ALREADY_RESOLVED: "already_resolved",
  STALE: "stale",
  SETTINGS_INVALID: "settings_invalid",
} as const;

type CaseWork = (tx: DbExecutor, audit: AuditRecorder) => Promise<SavedCase>;

async function run(work: (actorId: string) => CaseWork | null): Promise<CaseActionResult> {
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
  const job = work(viewer.personId);
  if (!job) return { status: "error" };
  try {
    const db = await appDb();
    const saved = await withAudit(db, auditContextFromRequest(await headers(), routeActor(viewer)), job);
    return { status: "ok", saved };
  } catch (error) {
    if (error instanceof CaseError) {
      if (error.code === "INVALID") return { status: "invalid", errors: error.errors };
      return { status: codeStatus[error.code] };
    }
    console.error("[orders] case save failed:", errorLabel(error));
    return { status: "error" };
  }
}

const text = z.string().max(4000);
const short = z.string().max(64);

/** Opens a complaint or warranty case on the order «#0142». */
export async function openCaseAction(orderNumber: string, draft: OpenCaseDraft): Promise<CaseActionResult> {
  return run((actorId) => {
    const input = z
      .object({ orderNumber: short, draft: z.object({ type: short, description: text }).strict() })
      .strict()
      .safeParse({ orderNumber, draft });
    if (!input.success) return null;
    return (tx, audit) => openCase(tx, audit, actorId, input.data);
  });
}

/** «Написать в WhatsApp» on the case the screen showed at `version`. */
export async function answerCaseAction(caseId: string, version: string): Promise<CaseActionResult> {
  return run((actorId) => {
    const input = z.object({ caseId: short, version: short }).strict().safeParse({ caseId, version });
    if (!input.success) return null;
    return (tx, audit) => answerCase(tx, audit, actorId, input.data);
  });
}

/** «Закрыть кейс» with its resolution. */
export async function resolveCaseAction(
  caseId: string,
  version: string,
  resolution: string,
): Promise<CaseActionResult> {
  return run((actorId) => {
    const input = z
      .object({ caseId: short, version: short, resolution: text })
      .strict()
      .safeParse({ caseId, version, resolution });
    if (!input.success) return null;
    return (tx, audit) => resolveCase(tx, audit, actorId, input.data);
  });
}
