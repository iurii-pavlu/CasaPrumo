/**
 * Sprints, objectives and key results created and edited in the panel (B-51b,
 * docs/BACKEND.md §4.13, docs/OKR.md). The active owner only, whatever the
 * role matrix says: a manager may edit Goals (their own tasks), not the OKRs.
 *
 * - `loadLaunchPlan`: the plan of docs/OKR.md, once, into an installation with
 *   no sprint; refused as soon as any sprint exists.
 * - Sprints never overlap, so every day has one current sprint at most.
 * - A key result bound to a metric has that metric's unit; its unit is fixed
 *   once it has a check-in, because the history is kept in that unit.
 * - Removing is a mark (`deleted_at`): check-ins and the journal stay. This
 *   week's and undated tasks of a removed key result stay on the board, linked
 *   to none.
 *
 * Every call runs inside the caller's `withAudit`: one transaction with one
 * journal entry per change, and none when nothing changed. Writes of the OKRs
 * run one at a time (an advisory lock). The last save wins; the journal keeps
 * what was there before.
 */
import { and, asc, count, eq, gte, inArray, isNull, lte, max, ne, or, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { KeyResult } from "@/demo/types";
import { krScoreBp, objectiveScoreBp } from "@/features/goals/scoring";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { weekOf } from "@/server/repositories/db/goals";
import { localDate } from "@/server/repositories/db/shared";
import { MAX_KR_VALUE } from "./checkins";
import { LAUNCH_SPRINT_DAYS, launchPlan, type PlanObjective } from "./launch-plan";
import { LEAD_TO_AGREED_QUOTE_METRIC } from "./metric-keys";
import { boundMetricValues, isBoundMetric, METRIC_UNITS } from "./metric-values";

export type OkrErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID"
  /** The dates touch another sprint. */
  | "OVERLAP"
  /** The launch plan is only for an installation with no sprint. */
  | "HAS_SPRINTS"
  /** The key result has check-ins in its unit. */
  | "UNIT_LOCKED"
  /** Too many objectives or key results in one sprint. */
  | "LIMIT";

/** The change cannot be made as asked; nothing was written. */
export class OkrError extends Error {
  readonly code: OkrErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: OkrErrorCode, message: string) {
    super(message);
    this.name = "OkrError";
    this.code = code;
  }
}

export const MAX_OKR_TEXT = 200;
export const MAX_SPRINT_DAYS = 366;
export const MAX_OBJECTIVES = 12;
/** The Friday review saves at most 30 check-ins in one go. */
export const MAX_KEY_RESULTS = 30;

type KrUnit = KeyResult["unit"];

export interface SprintInput {
  /** null = a new sprint. */
  id: string | null;
  name: string;
  /** ISO dates, both days included. */
  startsOn: string;
  endsOn: string;
  preparation: boolean;
}

export interface ObjectiveInput {
  id: string | null;
  /** The sprint of a new objective; ignored for an existing one, which stays in its sprint. */
  sprintId: string;
  /** At least one language; the screens repeat it in the other. */
  titleRu: string;
  titlePt: string;
}

export interface KeyResultInput {
  id: string | null;
  /** The objective of a new key result; ignored for an existing one. */
  objectiveId: string;
  labelRu: string;
  labelPt: string;
  unit: KrUnit;
  /** In the stored unit: a count, basis points, centavos, 1 for yes. */
  target: number;
  /** A metric of `BOUND_METRICS`, or null when the owner marks it. */
  metric: string | null;
  later: boolean;
}

export interface SavedOkr {
  id: string;
}

/**
 * Thrown when the form held what is already saved. Nothing is written, so there is nothing to
 * journal, and `withAudit` refuses to commit without an entry; the action answers «saved».
 */
export class OkrUnchanged extends Error {
  readonly id: string;

  constructor(id: string) {
    super("Nothing to change");
    this.name = "OkrUnchanged";
    this.id = id;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day: string, days: number) =>
  new Date(dayMs(day) + days * DAY_MS).toISOString().slice(0, 10);
const br = (day: string) => day.split("-").reverse().join("/");

function validDay(day: string): boolean {
  const ms = ISO_DAY.test(day) ? dayMs(day) : Number.NaN;
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

/** One line of text without control characters, or null when empty. */
function line(text: string): string | null {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length > MAX_OKR_TEXT) throw new OkrError("INVALID", "The text is too long");
  if (/\p{Cc}/u.test(clean)) throw new OkrError("INVALID", "The text has control characters");
  return clean || null;
}

/** Both languages of a title or label; at least one is filled. */
function texts(ru: string, pt: string): { ru: string | null; pt: string | null } {
  const both = { ru: line(ru), pt: line(pt) };
  if (!both.ru && !both.pt) throw new OkrError("INVALID", "A text in at least one language");
  return both;
}

const nameOf = (ru: string | null, pt: string | null) => ru ?? pt ?? "";

/** A target as the journal says it: "25", "25%", "R$ 750,00", "да". */
function targetText(unit: KrUnit, target: number): string {
  if (unit === "boolean") return "да";
  if (unit === "percent") return `${String(target / 100).replace(".", ",")}%`;
  if (unit === "moneyCents") return `R$ ${(target / 100).toFixed(2).replace(".", ",")}`;
  return String(target);
}

/** The active owner, with their row scope, and the lock that makes OKR writes run one by one. */
async function begin(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new OkrError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new OkrError("FORBIDDEN", "Only the active owner changes sprints, objectives and key results");
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('casa-prumo:okrs'))`);
}

async function sprintOf(tx: DbExecutor, id: string) {
  const [sprint] = UUID.test(id)
    ? await tx.select().from(schema.sprints).where(eq(schema.sprints.id, id))
    : [];
  if (!sprint) throw new OkrError("NOT_FOUND", "No such sprint");
  return sprint;
}

async function objectiveOf(tx: DbExecutor, id: string) {
  const [objective] = UUID.test(id)
    ? await tx
        .select()
        .from(schema.objectives)
        .where(and(eq(schema.objectives.id, id), isNull(schema.objectives.deletedAt)))
        .for("update")
    : [];
  if (!objective) throw new OkrError("NOT_FOUND", "No such objective");
  return objective;
}

async function keyResultOf(tx: DbExecutor, id: string) {
  const [found] = UUID.test(id)
    ? await tx
        .select({ objectiveId: schema.keyResults.objectiveId })
        .from(schema.keyResults)
        .where(and(eq(schema.keyResults.id, id), isNull(schema.keyResults.deletedAt)))
    : [];
  if (!found) throw new OkrError("NOT_FOUND", "No such key result");
  // The objective first, then its key result: the lock order of a check-in.
  const objective = await objectiveOf(tx, found.objectiveId);
  const [kr] = await tx
    .select()
    .from(schema.keyResults)
    .where(and(eq(schema.keyResults.id, id), isNull(schema.keyResults.deletedAt)))
    .for("update");
  if (!kr) throw new OkrError("NOT_FOUND", "No such key result");
  return { kr, objective };
}

/** Stores the objective's score from its key results as they are now, «позже» ones left out. */
async function refreshScore(
  tx: DbExecutor,
  objective: { id: string; sprintId: string },
  now: Date,
): Promise<void> {
  const sprint = await sprintOf(tx, objective.sprintId);
  const krs = await tx
    .select()
    .from(schema.keyResults)
    .where(
      and(
        eq(schema.keyResults.objectiveId, objective.id),
        eq(schema.keyResults.isLater, false),
        isNull(schema.keyResults.deletedAt),
      ),
    );
  const metrics = krs.some((k) => isBoundMetric(k.metricBinding))
    ? await boundMetricValues(tx, sprint, now)
    : new Map<string, number>();
  const scoreBp = objectiveScoreBp(
    krs.map((k) => krScoreBp(k.unit, metrics.get(k.metricBinding ?? "") ?? k.currentValue, k.targetValue)),
  );
  await tx
    .update(schema.objectives)
    .set({ scoreBp, updatedAt: now })
    .where(eq(schema.objectives.id, objective.id));
}

/** Creates or changes a sprint. */
export async function saveSprint(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: SprintInput,
  now: Date = new Date(),
): Promise<SavedOkr> {
  await begin(tx, actorId);
  const name = line(input.name);
  if (!name) throw new OkrError("INVALID", "The sprint has a name");
  if (!validDay(input.startsOn) || !validDay(input.endsOn)) throw new OkrError("INVALID", "Not a date");
  const days = (dayMs(input.endsOn) - dayMs(input.startsOn)) / DAY_MS + 1;
  if (days < 1 || days > MAX_SPRINT_DAYS) throw new OkrError("INVALID", "A sprint is 1 to 366 days");

  const before = input.id === null ? null : await sprintOf(tx, input.id);
  const [touching] = await tx
    .select({ id: schema.sprints.id })
    .from(schema.sprints)
    .where(
      and(
        lte(schema.sprints.startsOn, input.endsOn),
        gte(schema.sprints.endsOn, input.startsOn),
        before ? ne(schema.sprints.id, before.id) : undefined,
      ),
    )
    .limit(1);
  if (touching) throw new OkrError("OVERLAP", "The dates touch another sprint");

  const after = {
    name,
    startsOn: input.startsOn,
    endsOn: input.endsOn,
    isPreparation: input.preparation,
  };
  const span = `${br(after.startsOn)}–${br(after.endsOn)}`;
  if (!before) {
    const [created] = await tx
      .insert(schema.sprints)
      .values({
        ...after,
        // The sales sprint's main metric (BACKEND §20.2); a preparation has none.
        omtmMetricKey: input.preparation ? null : LEAD_TO_AGREED_QUOTE_METRIC,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.sprints.id });
    audit.record({
      section: "goals",
      action: "create",
      entityType: "sprint",
      entityId: created.id,
      summaryRu: `${input.preparation ? "Подготовка" : "Спринт"} «${name}» создан${input.preparation ? "а" : ""}: ${span}`,
      diff: { after },
    });
    return { id: created.id };
  }
  const old = {
    name: before.name,
    startsOn: before.startsOn,
    endsOn: before.endsOn,
    isPreparation: before.isPreparation,
  };
  if (JSON.stringify(old) === JSON.stringify(after)) throw new OkrUnchanged(before.id);
  await tx
    .update(schema.sprints)
    .set({
      ...after,
      // The main metric follows the kind of sprint, as at creation.
      ...(old.isPreparation !== after.isPreparation && {
        omtmMetricKey: after.isPreparation ? null : LEAD_TO_AGREED_QUOTE_METRIC,
      }),
      updatedAt: now,
    })
    .where(eq(schema.sprints.id, before.id));
  audit.record({
    section: "goals",
    action: "update",
    entityType: "sprint",
    entityId: before.id,
    summaryRu: `Спринт «${name}» изменён: ${br(old.startsOn)}–${br(old.endsOn)} → ${span}`,
    diff: { before: old, after },
  });
  return { id: before.id };
}

/** Creates or renames an objective. */
export async function saveObjective(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: ObjectiveInput,
  now: Date = new Date(),
): Promise<SavedOkr> {
  await begin(tx, actorId);
  const title = texts(input.titleRu, input.titlePt);
  if (input.id === null) {
    const sprint = await sprintOf(tx, input.sprintId);
    const [rows] = await tx
      .select({
        live: count(sql`case when ${schema.objectives.deletedAt} is null then 1 end`),
        last: max(schema.objectives.position),
      })
      .from(schema.objectives)
      .where(eq(schema.objectives.sprintId, sprint.id));
    if ((rows?.live ?? 0) >= MAX_OBJECTIVES) throw new OkrError("LIMIT", "Too many objectives");
    const number = (rows?.live ?? 0) + 1;
    const [created] = await tx
      .insert(schema.objectives)
      .values({
        sprintId: sprint.id,
        position: (rows?.last ?? 0) + 1,
        areaRu: `Цель ${number}`,
        areaPt: `Meta ${number}`,
        titleRu: title.ru,
        titlePt: title.pt,
        createdBy: actorId,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.objectives.id });
    audit.record({
      section: "goals",
      action: "create",
      entityType: "objective",
      entityId: created.id,
      summaryRu: `Цель «${nameOf(title.ru, title.pt)}» добавлена в «${sprint.name}»`,
      diff: { after: { sprintId: sprint.id, titleRu: title.ru, titlePt: title.pt } },
    });
    return { id: created.id };
  }
  const before = await objectiveOf(tx, input.id);
  if (before.titleRu === title.ru && before.titlePt === title.pt) throw new OkrUnchanged(before.id);
  await tx
    .update(schema.objectives)
    .set({ titleRu: title.ru, titlePt: title.pt, updatedAt: now })
    .where(eq(schema.objectives.id, before.id));
  audit.record({
    section: "goals",
    action: "update",
    entityType: "objective",
    entityId: before.id,
    summaryRu: `Цель «${nameOf(before.titleRu, before.titlePt)}» теперь «${nameOf(title.ru, title.pt)}»`,
    diff: {
      before: { titleRu: before.titleRu, titlePt: before.titlePt },
      after: { titleRu: title.ru, titlePt: title.pt },
    },
  });
  return { id: before.id };
}

/** Creates or changes a key result; the scores follow the new target at once. */
export async function saveKeyResult(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: KeyResultInput,
  now: Date = new Date(),
): Promise<SavedOkr> {
  await begin(tx, actorId);
  const label = texts(input.labelRu, input.labelPt);
  if (!(schema.krUnit.enumValues as readonly string[]).includes(input.unit))
    throw new OkrError("INVALID", "Unknown unit");
  const top = input.unit === "boolean" ? 1 : input.unit === "percent" ? 10_000 : MAX_KR_VALUE;
  if (!Number.isSafeInteger(input.target) || input.target < 1 || input.target > top)
    throw new OkrError("INVALID", "The target is not a whole number in range");
  if (input.metric !== null && (!isBoundMetric(input.metric) || METRIC_UNITS[input.metric] !== input.unit))
    throw new OkrError("INVALID", "The metric does not fit the unit");

  const after = {
    labelRu: label.ru,
    labelPt: label.pt,
    unit: input.unit,
    targetValue: input.target,
    metricBinding: input.metric,
    isLater: input.later,
  };
  const name = nameOf(label.ru, label.pt);

  if (input.id === null) {
    const objective = await objectiveOf(tx, input.objectiveId);
    const [inSprint] = await tx
      .select({ n: count() })
      .from(schema.keyResults)
      .innerJoin(schema.objectives, eq(schema.objectives.id, schema.keyResults.objectiveId))
      .where(
        and(
          eq(schema.objectives.sprintId, objective.sprintId),
          isNull(schema.objectives.deletedAt),
          isNull(schema.keyResults.deletedAt),
        ),
      );
    if ((inSprint?.n ?? 0) >= MAX_KEY_RESULTS) throw new OkrError("LIMIT", "Too many key results");
    const [rows] = await tx
      .select({ last: max(schema.keyResults.position) })
      .from(schema.keyResults)
      .where(eq(schema.keyResults.objectiveId, objective.id));
    const [created] = await tx
      .insert(schema.keyResults)
      .values({
        ...after,
        objectiveId: objective.id,
        position: (rows?.last ?? 0) + 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.keyResults.id });
    await refreshScore(tx, objective, now);
    audit.record({
      section: "goals",
      action: "create",
      entityType: "key_result",
      entityId: created.id,
      summaryRu: `KR «${name}» добавлен в цель «${nameOf(objective.titleRu, objective.titlePt)}»: норма ${targetText(input.unit, input.target)}${input.later ? ", позже" : ""}`,
      diff: { after: { objectiveId: objective.id, ...after } },
    });
    return { id: created.id };
  }

  const { kr, objective } = await keyResultOf(tx, input.id);
  const before = {
    labelRu: kr.labelRu,
    labelPt: kr.labelPt,
    unit: kr.unit,
    targetValue: kr.targetValue,
    metricBinding: kr.metricBinding,
    isLater: kr.isLater,
  };
  if (JSON.stringify(before) === JSON.stringify(after)) throw new OkrUnchanged(kr.id);
  if (before.unit !== after.unit) {
    const [history] = await tx
      .select({ n: count() })
      .from(schema.checkins)
      .where(eq(schema.checkins.krId, kr.id));
    if ((history?.n ?? 0) > 0) throw new OkrError("UNIT_LOCKED", "The key result has check-ins in its unit");
  }
  await tx
    .update(schema.keyResults)
    .set({
      ...after,
      // The score of the last check-in follows the new target; none before the first check-in.
      ...(kr.scoreBp !== null && { scoreBp: krScoreBp(after.unit, kr.currentValue, after.targetValue) }),
      updatedAt: now,
    })
    .where(eq(schema.keyResults.id, kr.id));
  await refreshScore(tx, objective, now);
  const changes = [
    before.labelRu !== after.labelRu || before.labelPt !== after.labelPt ? "текст" : null,
    before.targetValue !== after.targetValue || before.unit !== after.unit
      ? `норма ${targetText(before.unit, before.targetValue)} → ${targetText(after.unit, after.targetValue)}`
      : null,
    before.metricBinding !== after.metricBinding
      ? after.metricBinding
        ? "считает панель"
        : "отмечает владелец"
      : null,
    before.isLater !== after.isLater ? (after.isLater ? "отложен на потом" : "включён в оценку") : null,
  ].filter(Boolean);
  audit.record({
    section: "goals",
    action: "update",
    entityType: "key_result",
    entityId: kr.id,
    summaryRu: `KR «${name}» изменён: ${changes.join(", ")}`,
    diff: { before, after },
  });
  return { id: kr.id };
}

/** Tasks still on a week's board keep their place there, linked to no key result. */
async function unlinkTasks(tx: DbExecutor, krIds: string[], now: Date): Promise<number> {
  if (krIds.length === 0) return 0;
  const rows = await tx
    .update(schema.tasks)
    .set({ krId: null, updatedAt: now })
    .where(
      and(
        inArray(schema.tasks.krId, krIds),
        isNull(schema.tasks.deletedAt),
        or(isNull(schema.tasks.dueDate), gte(schema.tasks.dueDate, weekOf(localDate(now)).from)),
      ),
    )
    .returning({ id: schema.tasks.id });
  return rows.length;
}

const tasksNote = (n: number) => (n > 0 ? `; задач без KR: ${n}` : "");

/** Removes a key result; its check-ins stay in the history. */
export async function removeKeyResult(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  id: string,
  now: Date = new Date(),
): Promise<SavedOkr> {
  await begin(tx, actorId);
  const { kr, objective } = await keyResultOf(tx, id);
  await tx
    .update(schema.keyResults)
    .set({ deletedAt: now, updatedAt: now })
    .where(eq(schema.keyResults.id, kr.id));
  const tasks = await unlinkTasks(tx, [kr.id], now);
  await refreshScore(tx, objective, now);
  audit.record({
    section: "goals",
    action: "delete",
    entityType: "key_result",
    entityId: kr.id,
    summaryRu: `KR «${nameOf(kr.labelRu, kr.labelPt)}» убран${tasksNote(tasks)}`,
    diff: {
      before: {
        objectiveId: objective.id,
        unit: kr.unit,
        targetValue: kr.targetValue,
        currentValue: kr.currentValue,
        metricBinding: kr.metricBinding,
        isLater: kr.isLater,
      },
    },
  });
  return { id: kr.id };
}

/** Removes an objective with its key results. */
export async function removeObjective(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  id: string,
  now: Date = new Date(),
): Promise<SavedOkr> {
  await begin(tx, actorId);
  const objective = await objectiveOf(tx, id);
  const krs = await tx
    .update(schema.keyResults)
    .set({ deletedAt: now, updatedAt: now })
    .where(and(eq(schema.keyResults.objectiveId, objective.id), isNull(schema.keyResults.deletedAt)))
    .returning({ id: schema.keyResults.id });
  await tx
    .update(schema.objectives)
    .set({ deletedAt: now, updatedAt: now })
    .where(eq(schema.objectives.id, objective.id));
  const krIds = krs.map((k) => k.id);
  const tasks = await unlinkTasks(tx, krIds, now);
  audit.record({
    section: "goals",
    action: "delete",
    entityType: "objective",
    entityId: objective.id,
    summaryRu: `Цель «${nameOf(objective.titleRu, objective.titlePt)}» убрана, её KR: ${krIds.length}${tasksNote(tasks)}`,
    diff: { before: { sprintId: objective.sprintId, keyResultIds: krIds } },
  });
  return { id: objective.id };
}

export interface LoadedPlan {
  preparationId: string;
  sprintId: string;
  objectives: number;
  keyResults: number;
}

async function insertObjectives(
  tx: DbExecutor,
  actorId: string,
  sprintId: string,
  objectives: readonly PlanObjective[],
  now: Date,
): Promise<number> {
  let keyResults = 0;
  for (const [i, o] of objectives.entries()) {
    const [row] = await tx
      .insert(schema.objectives)
      .values({
        sprintId,
        position: i + 1,
        areaRu: o.areaRu,
        areaPt: o.areaPt,
        titleRu: o.ru,
        titlePt: o.pt,
        createdBy: actorId,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.objectives.id });
    await tx.insert(schema.keyResults).values(
      o.keyResults.map((kr, position) => ({
        objectiveId: row.id,
        position: position + 1,
        labelRu: kr.ru,
        labelPt: kr.pt,
        unit: kr.unit,
        targetValue: kr.target,
        metricBinding: kr.metric ?? null,
        isLater: kr.later ?? false,
        createdAt: now,
        updatedAt: now,
      })),
    );
    keyResults += o.keyResults.length;
  }
  return keyResults;
}

/**
 * Writes the launch plan once. The 60-day sprint starts on `startsOn`; the
 * preparation runs from today (or from the day before the sprint, when that
 * is already past) to the day before the sprint.
 */
export async function loadLaunchPlan(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: { startsOn: string },
  now: Date = new Date(),
): Promise<LoadedPlan> {
  await begin(tx, actorId);
  const today = localDate(now);
  if (!validDay(input.startsOn)) throw new OkrError("INVALID", "Not a date");
  if (Math.abs(dayMs(input.startsOn) - dayMs(today)) > MAX_SPRINT_DAYS * DAY_MS)
    throw new OkrError("INVALID", "The sprint starts within a year of today");
  const [existing] = await tx
    .select({ id: schema.sprints.id })
    .from(schema.sprints)
    .orderBy(asc(schema.sprints.startsOn))
    .limit(1);
  if (existing) throw new OkrError("HAS_SPRINTS", "The installation already has a sprint");

  const eve = addDays(input.startsOn, -1);
  const dates = {
    preparation: { startsOn: today < eve ? today : eve, endsOn: eve },
    sprint: { startsOn: input.startsOn, endsOn: addDays(input.startsOn, LAUNCH_SPRINT_DAYS - 1) },
  };
  const [preparation] = await tx
    .insert(schema.sprints)
    .values({
      name: launchPlan.preparation.name,
      ...dates.preparation,
      isPreparation: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.sprints.id });
  const [sprint] = await tx
    .insert(schema.sprints)
    .values({
      name: launchPlan.sprint.name,
      ...dates.sprint,
      omtmMetricKey: LEAD_TO_AGREED_QUOTE_METRIC,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.sprints.id });
  const keyResults =
    (await insertObjectives(tx, actorId, preparation.id, launchPlan.preparation.objectives, now)) +
    (await insertObjectives(tx, actorId, sprint.id, launchPlan.sprint.objectives, now));
  const objectives = launchPlan.preparation.objectives.length + launchPlan.sprint.objectives.length;
  audit.record({
    section: "goals",
    action: "create",
    entityType: "sprint",
    entityId: sprint.id,
    summaryRu: `План запуска загружен: подготовка до ${br(eve)}, спринт ${br(dates.sprint.startsOn)}–${br(dates.sprint.endsOn)}, целей ${objectives}, KR ${keyResults}`,
    diff: { after: { preparationId: preparation.id, sprintId: sprint.id, ...dates, objectives, keyResults } },
  });
  return { preparationId: preparation.id, sprintId: sprint.id, objectives, keyResults };
}
