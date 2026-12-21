"use server";

/**
 * Goals → the KR check-in sheet (B-28b, docs/BACKEND.md §4.13) and the tasks
 * of the week (B-29a, §4.14). With the
 * database the owner's check-in is saved on the server (`recordCheckin`, which
 * checks the person again and takes a bound KR's value from the data); in the
 * demo the action answers "demo" and the screen keeps the check-in on this
 * page, as in Phase A.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { AccessDenied, authorize, routeActor } from "@/server/access";
import { auditContextFromRequest, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { errorLabel } from "@/server/auth";
import { CheckinError, MAX_COMMENT, MAX_KR_VALUE, recordCheckin } from "@/server/goals/checkins";
import { createTask, MAX_TASK_TITLE, setTaskStatus, TASK_STATUSES, TaskError } from "@/server/goals/tasks";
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

export type TaskActionResult =
  | { status: "ok"; id: string }
  | { status: "invalid" | "not_found" | "stale" | "demo" | "signed_out" | "forbidden" | "error" };

const taskStatusInput = z.enum(TASK_STATUSES);

const newTaskInput = z
  .object({
    assigneeId: z.string().max(64),
    title: z
      .string()
      .min(1)
      .max(MAX_TASK_TITLE + 50),
    locale: z.enum(["ru", "pt-BR"]),
    krId: z.string().max(64).nullable(),
  })
  .strict();

const statusInput = z
  .object({ taskId: z.string().max(64), from: taskStatusInput, status: taskStatusInput })
  .strict();

/** Runs one task write for the signed-in person (B-29a, docs/BACKEND.md §4.14). */
async function taskWrite(
  write: (tx: DbExecutor, audit: AuditRecorder, actorId: string) => Promise<{ id: string }>,
): Promise<TaskActionResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("goals", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    const saved = await withAudit(db, context, (tx, audit) => write(tx, audit, viewer.personId));
    return { status: "ok", id: saved.id };
  } catch (error) {
    if (error instanceof TaskError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "NOT_FOUND") return { status: "not_found" };
      if (error.code === "STALE") return { status: "stale" };
      if (error.code === "INVALID") return { status: "invalid" };
    }
    console.error("[goals] task write failed:", errorLabel(error));
    return { status: "error" };
  }
}

/** Adds a task of this week («+ Добавить задачу»). */
export async function addTaskAction(task: z.input<typeof newTaskInput>): Promise<TaskActionResult> {
  const parsed = newTaskInput.safeParse(task);
  if (!parsed.success) return dataSource() === "db" ? { status: "invalid" } : { status: "demo" };
  return taskWrite((tx, audit, actorId) => createTask(tx, audit, actorId, parsed.data));
}

/** Moves a task on (a click on the task). */
export async function setTaskStatusAction(change: z.input<typeof statusInput>): Promise<TaskActionResult> {
  const parsed = statusInput.safeParse(change);
  if (!parsed.success) return dataSource() === "db" ? { status: "invalid" } : { status: "demo" };
  return taskWrite((tx, audit, actorId) => setTaskStatus(tx, audit, actorId, parsed.data));
}

export type ReviewCheckInsResult =
  | { status: "ok"; count: number }
  | { status: "invalid" | "not_found" | "demo" | "signed_out" | "forbidden" | "error" };

const reviewInput = z
  .object({
    rows: z
      .array(
        z
          .object({
            krId: z.string().max(64),
            value: z.int().min(0).max(MAX_KR_VALUE).nullable(),
            confidence: z.int().min(1).max(10),
          })
          .strict(),
      )
      .min(1)
      .max(30),
    comment: z.string().max(MAX_COMMENT + 100),
  })
  .strict();

/**
 * Saves the Friday review's check-ins (B-29b, docs/BACKEND.md §4.15): one
 * check-in per key result with the week's comment, all in one transaction,
 * so either every KR is checked in or none.
 */
export async function reviewCheckInsAction(
  review: z.input<typeof reviewInput>,
): Promise<ReviewCheckInsResult> {
  if (dataSource() !== "db") return { status: "demo" };
  let viewer;
  try {
    viewer = await authorize("goals", "edit");
  } catch (error) {
    if (error instanceof AccessDenied) return { status: error.status === 401 ? "signed_out" : "forbidden" };
    throw error;
  }
  if (!viewer) return { status: "signed_out" };
  const parsed = reviewInput.safeParse(review);
  if (!parsed.success) return { status: "invalid" };
  const ids = parsed.data.rows.map((r) => r.krId);
  if (new Set(ids).size !== ids.length) return { status: "invalid" };
  try {
    const db = await appDb();
    const context = auditContextFromRequest(await headers(), routeActor(viewer));
    await withAudit(db, context, async (tx, audit) => {
      for (const row of parsed.data.rows)
        await recordCheckin(tx, audit, viewer.personId, { ...row, comment: parsed.data.comment });
    });
    return { status: "ok", count: parsed.data.rows.length };
  } catch (error) {
    if (error instanceof CheckinError) {
      if (error.code === "FORBIDDEN") return { status: "forbidden" };
      if (error.code === "NOT_FOUND") return { status: "not_found" };
      if (error.code === "INVALID") return { status: "invalid" };
    }
    console.error("[goals] review check-ins failed:", errorLabel(error));
    return { status: "error" };
  }
}
