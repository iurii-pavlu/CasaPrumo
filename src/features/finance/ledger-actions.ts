"use server";

/**
 * Server actions of Finance → Операции (B-27): add, change and delete a
 * hand-typed ledger row. With the database the row is saved with its journal
 * entry; in the demo the actions answer "demo" and the screen keeps the change
 * on this page only. Only a status (and the saved row's id and version) comes
 * back, never another row.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { errorLabel } from "@/server/auth";
import {
  createLedgerEntry,
  deleteLedgerEntry,
  LedgerError,
  updateLedgerEntry,
  type SavedLedgerEntry,
} from "@/server/finance";
import { appDb, dataSource } from "@/server/repositories";
import type { LedgerDraft, LedgerErrors } from "./ledger-entry";

export type LedgerActionResult =
  | { status: "ok"; entry: SavedLedgerEntry }
  | { status: "invalid"; errors: LedgerErrors }
  | {
      status:
        | "not_found"
        | "locked"
        | "stale"
        | "unchanged"
        | "duplicate"
        | "demo"
        | "signed_out"
        | "forbidden"
        | "error";
    };

// What the form sends: strings only, a bounded size, nothing else.
const draftInput = z
  .object({
    type: z.string().max(20),
    category: z.string().max(40),
    amount: z.string().max(40),
    date: z.string().max(20),
    method: z.string().max(20),
    orderNumber: z.string().max(20),
    note: z.string().max(600),
  })
  .strict();
const reasonInput = z.string().max(600);
const idInput = z.string().max(64);
const versionInput = z.string().max(40);

const codeStatus = {
  NOT_FOUND: "not_found",
  LOCKED: "locked",
  STALE: "stale",
  UNCHANGED: "unchanged",
  DUPLICATE: "duplicate",
  FORBIDDEN: "forbidden",
} as const;

type LedgerWork = (tx: DbExecutor, audit: AuditRecorder) => Promise<SavedLedgerEntry>;

/** Checks the person, then runs `work` in one journalled transaction and maps its errors. */
async function run(work: (actorId: string) => LedgerWork | null): Promise<LedgerActionResult> {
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
    const job = work(viewer.personId);
    if (!job) return { status: "error" };
    const entry = await withAudit(db, context, job);
    return { status: "ok", entry };
  } catch (error) {
    if (error instanceof LedgerError) {
      if (error.code === "INVALID") return { status: "invalid", errors: error.errors };
      if (error.code === "ORDER_NOT_FOUND") return { status: "invalid", errors: error.errors };
      if (error.code in codeStatus) return { status: codeStatus[error.code as keyof typeof codeStatus] };
    }
    console.error("[finance] ledger save failed:", errorLabel(error));
    return { status: "error" };
  }
}

/** «+ Операция»: adds a row. `allowDuplicate` after the owner confirmed the repeat warning. */
export async function createLedgerEntryAction(
  draft: LedgerDraft,
  allowDuplicate: boolean,
): Promise<LedgerActionResult> {
  return run((actorId) => {
    const input = draftInput.safeParse(draft);
    if (!input.success || typeof allowDuplicate !== "boolean") return null;
    return (tx, audit) => createLedgerEntry(tx, audit, actorId, { draft: input.data, allowDuplicate });
  });
}

/** Changes a hand-typed row the owner opened at `version`, with a reason. */
export async function updateLedgerEntryAction(
  id: string,
  version: string,
  draft: LedgerDraft,
  reason: string,
): Promise<LedgerActionResult> {
  return run((actorId) => {
    const input = z
      .object({ id: idInput, version: versionInput, draft: draftInput, reason: reasonInput })
      .strict()
      .safeParse({ id, version, draft, reason });
    if (!input.success) return null;
    return (tx, audit) => updateLedgerEntry(tx, audit, actorId, input.data);
  });
}

/** Deletes (soft) a hand-typed row the owner opened at `version`, with a reason. */
export async function deleteLedgerEntryAction(
  id: string,
  version: string,
  reason: string,
): Promise<LedgerActionResult> {
  return run((actorId) => {
    const input = z
      .object({ id: idInput, version: versionInput, reason: reasonInput })
      .strict()
      .safeParse({ id, version, reason });
    if (!input.success) return null;
    return async (tx, audit) => {
      const deleted = await deleteLedgerEntry(tx, audit, actorId, input.data);
      return { id: deleted.id, version: "" };
    };
  });
}
