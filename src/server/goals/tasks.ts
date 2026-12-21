/**
 * Weekly tasks (B-29a, PLANNER_DEV §5 Goals "weekly tasks per person linked
 * to KRs", docs/03_screens.md S-01 «Задачи недели»): a person adds a task of
 * the week and moves it on (not started → in progress → done).
 *
 * Who may do what (docs/03_screens.md §8 "own tasks"; row-level security on
 * `tasks`, migration 0013, repeats it):
 * - the active owner adds a task for any active person and changes any task;
 * - an active manager or contractor adds and changes their own tasks only;
 * - nobody else writes tasks.
 *
 * A new task is due on the Sunday of the week it was added in, so it shows on
 * this week's board; the title is kept in the language it was typed in (the
 * other language repeats it on the screen). Every write is one journal entry
 * in Goals.
 */
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { Role } from "@/demo/types";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { localDate } from "@/server/repositories/db/shared";
import { weekOf } from "@/server/repositories/db/goals";

export type TaskErrorCode = "FORBIDDEN" | "NOT_FOUND" | "INVALID" | "STALE";

/** The task cannot be written as asked; nothing was written. */
export class TaskError extends Error {
  readonly code: TaskErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: TaskErrorCode, message: string) {
    super(message);
    this.name = "TaskError";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_TASK_TITLE = 200;
export const TASK_STATUSES = ["todo", "in_progress", "scheduled", "done"] as const;
export type TaskStatusValue = (typeof TASK_STATUSES)[number];

const WRITERS: readonly Role[] = ["owner", "manager", "contractor"];

const statusRu: Record<TaskStatusValue, string> = {
  todo: "не начато",
  in_progress: "в работе",
  scheduled: "в графике",
  done: "готово",
};

export interface NewTaskInput {
  assigneeId: string;
  title: string;
  /** The language the title was typed in. */
  locale: "ru" | "pt-BR";
  /** The key result the task moves; null for none. */
  krId: string | null;
}

export interface SavedTask {
  id: string;
  assigneeId: string;
  krId: string | null;
  status: TaskStatusValue;
  dueDate: string | null;
}

interface Actor {
  id: string;
  role: Role;
}

/** The active person writing, with the row scope of their role set on the transaction. */
async function writer(tx: DbExecutor, actorId: string): Promise<Actor> {
  if (!UUID.test(actorId)) throw new TaskError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || !WRITERS.includes(actor.role))
    throw new TaskError("FORBIDDEN", "Only the active owner, manager or contractor writes tasks");
  await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));
  return { id: actorId, role: actor.role };
}

const titleOf = (ru: string | null, pt: string | null) => (ru?.trim() ? ru : (pt ?? "")).trim();

/** Adds a task of this week, inside the caller's `withAudit`. */
export async function createTask(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: NewTaskInput,
  now: Date = new Date(),
): Promise<SavedTask> {
  const actor = await writer(tx, actorId);
  const title = input.title.trim().replace(/\s+/g, " ");
  if (!title || title.length > MAX_TASK_TITLE)
    throw new TaskError("INVALID", "A title of 1 to 200 characters");
  if (input.locale !== "ru" && input.locale !== "pt-BR") throw new TaskError("INVALID", "Unknown language");
  if (!UUID.test(input.assigneeId)) throw new TaskError("NOT_FOUND", "No such person");
  if (actor.role !== "owner" && input.assigneeId !== actor.id)
    throw new TaskError("FORBIDDEN", "A manager or contractor adds their own tasks only");

  const [assignee] = await tx
    .select({ name: schema.users.name, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, input.assigneeId));
  if (!assignee || assignee.status !== "active") throw new TaskError("NOT_FOUND", "No such person");

  let krLabel: string | null = null;
  if (input.krId !== null) {
    if (!UUID.test(input.krId)) throw new TaskError("NOT_FOUND", "No such key result");
    const [kr] = await tx
      .select({ labelRu: schema.keyResults.labelRu, labelPt: schema.keyResults.labelPt })
      .from(schema.keyResults)
      .where(and(eq(schema.keyResults.id, input.krId), isNull(schema.keyResults.deletedAt)));
    if (!kr) throw new TaskError("NOT_FOUND", "No such key result");
    krLabel = titleOf(kr.labelRu, kr.labelPt);
  }

  const dueDate = weekOf(localDate(now)).to;
  const [task] = await tx
    .insert(schema.tasks)
    .values({
      assigneeId: input.assigneeId,
      krId: input.krId,
      titleRu: input.locale === "ru" ? title : null,
      titlePt: input.locale === "pt-BR" ? title : null,
      dueDate,
      status: "todo",
      source: "manual",
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.tasks.id });

  audit.record({
    section: "goals",
    action: "create",
    entityType: "task",
    entityId: task.id,
    summaryRu: `Задача недели «${title}» для ${assignee.name}${krLabel ? `, KR «${krLabel}»` : ""}, до ${dueDate}`,
    diff: { after: { assigneeId: input.assigneeId, krId: input.krId, title, dueDate, status: "todo" } },
  });
  return { id: task.id, assigneeId: input.assigneeId, krId: input.krId, status: "todo", dueDate };
}

/**
 * Moves a task from the status the page showed (`from`) to `status`, inside
 * the caller's `withAudit`. If the task was changed meanwhile (another device,
 * another person) nothing is written and the page reloads it ("STALE").
 */
export async function setTaskStatus(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: { taskId: string; from: TaskStatusValue; status: TaskStatusValue },
  now: Date = new Date(),
): Promise<SavedTask> {
  const actor = await writer(tx, actorId);
  if (
    !TASK_STATUSES.includes(input.status) ||
    !TASK_STATUSES.includes(input.from) ||
    input.from === input.status
  )
    throw new TaskError("INVALID", "Unknown status or no change");
  if (!UUID.test(input.taskId)) throw new TaskError("NOT_FOUND", "No such task");

  // Row-level security already hides other people's tasks from a manager or contractor.
  const [task] = await tx
    .select()
    .from(schema.tasks)
    .where(and(eq(schema.tasks.id, input.taskId), isNull(schema.tasks.deletedAt)))
    .for("update");
  if (!task) throw new TaskError("NOT_FOUND", "No such task");
  if (actor.role !== "owner" && task.assigneeId !== actor.id)
    throw new TaskError("FORBIDDEN", "A manager or contractor changes their own tasks only");

  if (task.status !== input.from) throw new TaskError("STALE", "The task was changed meanwhile");

  const doneAt = input.status === "done" ? now : null;
  await tx
    .update(schema.tasks)
    .set({ status: input.status, doneAt, updatedAt: now })
    .where(eq(schema.tasks.id, task.id));

  audit.record({
    section: "goals",
    action: "update",
    entityType: "task",
    entityId: task.id,
    summaryRu: `Задача недели «${titleOf(task.titleRu, task.titlePt)}»: ${statusRu[task.status]} → ${statusRu[input.status]}`,
    diff: { before: { status: task.status }, after: { status: input.status } },
  });
  return {
    id: task.id,
    assigneeId: task.assigneeId,
    krId: task.krId,
    status: input.status,
    dueDate: task.dueDate,
  };
}
