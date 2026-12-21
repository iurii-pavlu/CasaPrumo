/**
 * The Friday review from PostgreSQL (B-29b, docs/BACKEND.md §4.15): for the
 * week holding `now` (Monday to Sunday, São Paulo), every key result of the
 * current sprint at the start of the week and now, and the week's tasks per
 * person. The Planner's run and insights stay off (`planner: null`) until
 * Phase E. The owner's page only (the route is owner-only).
 *
 * - A KR bound to a metric is counted from the data twice: from the sprint's
 *   start up to Monday 00:00, and up to now (0 at the start when the sprint
 *   began this week).
 * - Any other KR ends the week at its last check-in and starts it at the last
 *   check-in before Monday; with none before Monday its start is 0 when the
 *   sprint began this week, and unknown (null) otherwise.
 */
import { and, asc, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import * as schema from "@/db/schema";
import type {
  FridayReviewData,
  ReviewKrValues,
  ReviewPersonTasks,
} from "@/features/goals/friday-review-data";
import type { DbExecutor } from "@/server/audit/types";
import { boundMetricValues, isBoundMetric, sprintStartInstant } from "@/server/goals/metric-values";
import { assigneeLine, currentSprint, krScreenValue, loadSprintObjectives, weekOf } from "./goals";
import { localDate, peopleOf } from "./shared";

export async function loadFridayReview(db: DbExecutor, now: Date = new Date()): Promise<FridayReviewData> {
  const week = weekOf(localDate(now));
  const weekStart = sprintStartInstant(week.from);
  const objectives = await loadSprintObjectives(db, now);
  const keyResults = objectives.flatMap((o) => o.keyResults);
  const { sprint } = await currentSprint(db, now);
  const sprintBeganThisWeek = !sprint || sprint.startsOn >= week.from;

  const krRows =
    keyResults.length > 0
      ? await db
          .select({
            id: schema.keyResults.id,
            unit: schema.keyResults.unit,
            metricBinding: schema.keyResults.metricBinding,
          })
          .from(schema.keyResults)
          .where(
            inArray(
              schema.keyResults.id,
              keyResults.map((kr) => kr.id),
            ),
          )
      : [];
  const atWeekStart =
    sprint && !sprintBeganThisWeek && krRows.some((kr) => isBoundMetric(kr.metricBinding))
      ? await boundMetricValues(db, sprint.startsOn, weekStart)
      : new Map<string, number>();

  const values: Record<string, ReviewKrValues> = {};
  for (const row of krRows) {
    const shown = keyResults.find((kr) => kr.id === row.id)!;
    // The end is what Goals shows now (counted for a bound KR, the last check-in otherwise).
    const end = shown.current;
    let start: number | null;
    if (isBoundMetric(row.metricBinding)) {
      start = sprintBeganThisWeek ? 0 : krScreenValue(row.unit, atWeekStart.get(row.metricBinding) ?? 0);
    } else {
      const [before] = await db
        .select({ value: schema.checkins.value })
        .from(schema.checkins)
        .where(and(eq(schema.checkins.krId, row.id), lt(schema.checkins.createdAt, weekStart)))
        .orderBy(desc(schema.checkins.createdAt))
        .limit(1);
      start = before ? krScreenValue(row.unit, before.value) : sprintBeganThisWeek ? 0 : null;
    }
    values[row.id] = { start, end };
  }

  const people = await peopleOf(db);
  const taskRows = await db
    .select({
      assigneeId: schema.tasks.assigneeId,
      status: schema.tasks.status,
      dueDate: schema.tasks.dueDate,
      krId: schema.tasks.krId,
    })
    .from(schema.tasks)
    .where(isNull(schema.tasks.deletedAt))
    .orderBy(asc(schema.tasks.createdAt));
  const krIds = new Set(keyResults.map((kr) => kr.id));
  const tasks = new Map<string, ReviewPersonTasks>();
  for (const task of taskRows) {
    // The same tasks as the Goals board: of this sprint's KRs (or none), due this week or undated.
    if (task.krId !== null && !krIds.has(task.krId)) continue;
    if (task.dueDate !== null && (task.dueDate < week.from || task.dueDate > week.to)) continue;
    const person = people.find((p) => p.id === task.assigneeId);
    const entry = tasks.get(task.assigneeId) ?? {
      assigneeId: task.assigneeId,
      line: person ? assigneeLine(person) : { ru: "—", "pt-BR": "—" },
      done: 0,
      total: 0,
    };
    entry.total += 1;
    if (task.status === "done") entry.done += 1;
    tasks.set(task.assigneeId, entry);
  }

  return { week, keyResults, values, tasks: [...tasks.values()], planner: null, source: "db" };
}
