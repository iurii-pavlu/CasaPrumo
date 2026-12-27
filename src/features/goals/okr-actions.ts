"use server";

/**
 * Sprints, objectives and key results changed from the panel (B-51b,
 * docs/BACKEND.md §4.13). Each action checks the `goals` edit right, then the
 * service (`src/server/goals/okrs.ts`) checks that the person is the active
 * owner: a manager may edit Goals, not the OKRs. In the demo nothing is saved.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import {
  loadLaunchPlan,
  MAX_OKR_TEXT,
  OkrError,
  type OkrErrorCode,
  OkrUnchanged,
  removeKeyResult,
  removeObjective,
  saveKeyResult,
  saveObjective,
  saveSprint,
} from "@/server/goals/okrs";
import { appDb, dataSource } from "@/server/repositories";

export type OkrActionResult =
  | { status: "ok"; id: string; changed: boolean }
  | {
      status:
        | "invalid"
        | "not_found"
        | "overlap"
        | "has_sprints"
        | "unit_locked"
        | "limit"
        | "demo"
        | "signed_out"
        | "forbidden"
        | "error";
    };

const statusOf = {
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  INVALID: "invalid",
  OVERLAP: "overlap",
  HAS_SPRINTS: "has_sprints",
  UNIT_LOCKED: "unit_locked",
  LIMIT: "limit",
} as const satisfies Record<OkrErrorCode, string>;

/** Room for spaces around the text; the service trims it and checks the length. */
const text = z.string().max(MAX_OKR_TEXT + 100);
const id = z.string().max(64);
const day = z.string().max(10);

const planInput = z.object({ startsOn: day }).strict();
const sprintInput = z
  .object({ id: id.nullable(), name: text, startsOn: day, endsOn: day, preparation: z.boolean() })
  .strict();
const objectiveInput = z.object({ id: id.nullable(), sprintId: id, titleRu: text, titlePt: text }).strict();
const keyResultInput = z
  .object({
    id: id.nullable(),
    objectiveId: id,
    labelRu: text,
    labelPt: text,
    unit: z.enum(["count", "percent", "moneyCents", "boolean"]),
    target: z.int(),
    metric: z.string().max(64).nullable(),
    later: z.boolean(),
  })
  .strict();

type Write = (tx: DbExecutor, audit: AuditRecorder, actorId: string) => Promise<{ id: string }>;

/** Runs one OKR write for the signed-in person, in one journalled transaction. */
async function okrWrite<T>(schema: z.ZodType<T>, raw: unknown, write: (input: T) => Write) {
  if (dataSource() !== "db") return { status: "demo" } as OkrActionResult;
  let viewer;
  try {
    viewer = await authorize("goals", "edit");
  } catch (error) {
    if (error instanceof AccessDenied)
      return { status: error.status === 401 ? "signed_out" : "forbidden" } as OkrActionResult;
    throw error;
  }
  if (!viewer) return { status: "signed_out" } as OkrActionResult;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { status: "invalid" } as OkrActionResult;
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const saved = await withAudit(db, context, (tx, audit) => write(parsed.data)(tx, audit, viewer.personId));
    return { status: "ok", id: saved.id, changed: true } as OkrActionResult;
  } catch (error) {
    if (error instanceof OkrUnchanged)
      return { status: "ok", id: error.id, changed: false } as OkrActionResult;
    if (error instanceof OkrError) return { status: statusOf[error.code] } as OkrActionResult;
    console.error("[goals] OKR write failed:", errorLabel(error));
    return { status: "error" } as OkrActionResult;
  }
}

/** Loads the plan of docs/OKR.md into an installation with no sprint, once. */
export async function loadLaunchPlanAction(input: z.input<typeof planInput>): Promise<OkrActionResult> {
  return okrWrite(planInput, input, (plan) => async (tx, audit, actorId) => {
    const loaded = await loadLaunchPlan(tx, audit, actorId, plan);
    return { id: loaded.sprintId };
  });
}

export async function saveSprintAction(input: z.input<typeof sprintInput>): Promise<OkrActionResult> {
  return okrWrite(
    sprintInput,
    input,
    (sprint) => (tx, audit, actorId) => saveSprint(tx, audit, actorId, sprint),
  );
}

export async function saveObjectiveAction(input: z.input<typeof objectiveInput>): Promise<OkrActionResult> {
  return okrWrite(
    objectiveInput,
    input,
    (objective) => (tx, audit, actorId) => saveObjective(tx, audit, actorId, objective),
  );
}

export async function saveKeyResultAction(input: z.input<typeof keyResultInput>): Promise<OkrActionResult> {
  return okrWrite(
    keyResultInput,
    input,
    (kr) => (tx, audit, actorId) => saveKeyResult(tx, audit, actorId, kr),
  );
}

/** Removes an objective with its key results; the history stays. */
export async function removeObjectiveAction(objectiveId: string): Promise<OkrActionResult> {
  return okrWrite(
    id,
    objectiveId,
    (target) => (tx, audit, actorId) => removeObjective(tx, audit, actorId, target),
  );
}

export async function removeKeyResultAction(krId: string): Promise<OkrActionResult> {
  return okrWrite(id, krId, (target) => (tx, audit, actorId) => removeKeyResult(tx, audit, actorId, target));
}
