/**
 * Goals from PostgreSQL (B-06b): the current sprint's objectives and key
 * results and the week's tasks, in the shapes the Phase A Goals screen reads
 * (`GoalsData`), and the overview cards (`goals-overview.ts`, B-06c).
 * Key results bound to a metric are counted from the data and every score is
 * computed from the values (B-28); tasks are written by
 * `src/server/goals/tasks.ts` (B-29a); the Planner stays off (`planner: null`)
 * until Phase E.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { WeekTask } from "@/demo/goals-week";
import type { KeyResult, LocalizedText, Objective, Person } from "@/demo/types";
import type { GoalsData } from "@/features/goals/data";
import { messages } from "@/i18n/messages";
import { seesEveryonesTasks, type RowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { krScoreBp, objectiveScoreBp } from "@/features/goals/scoring";
import { boundMetricValues, isBoundMetric } from "@/server/goals/metric-values";
import { loadGoalsOverview } from "./goals-overview";
import { localDate, peopleOf } from "./shared";

/**
 * Text typed in one or both languages, shown in both: the missing language
 * repeats the other (the database requires at least one).
 */
export function bothLanguages(ru: string | null, pt: string | null): LocalizedText {
  const r = ru?.trim() ? ru : null;
  const p = pt?.trim() ? pt : null;
  return { ru: r ?? p ?? "", "pt-BR": p ?? r ?? "" };
}

/** A stored KR value in the screen's unit: percents are kept in basis points (2500 = 25%). */
export function krScreenValue(unit: KeyResult["unit"], stored: number): number {
  return unit === "percent" ? stored / 100 : stored;
}

/** Monday to Sunday of the week holding `day` (ISO dates). */
export function weekOf(day: string): { from: string; to: string } {
  const date = new Date(`${day}T00:00:00Z`);
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  const monday = new Date(date.getTime() - sinceMonday * 86_400_000);
  const sunday = new Date(monday.getTime() + 6 * 86_400_000);
  return { from: monday.toISOString().slice(0, 10), to: sunday.toISOString().slice(0, 10) };
}

/** "IU" from "Iurii", "AS" from "Ana Souza". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}

/** "Iurii · Владелец": the person's name and role, as the task list names people. */
export function assigneeLine(person: Person): LocalizedText {
  return {
    ru: `${person.displayName.ru} · ${messages.ru.shell.roles[person.role]}`,
    "pt-BR": `${person.displayName["pt-BR"]} · ${messages["pt-BR"].shell.roles[person.role]}`,
  };
}

/** Short name for "KR: …": the label without what follows a colon. */
function shortLabel(label: LocalizedText): LocalizedText {
  const cut = (s: string) => s.split(":")[0].trim();
  return { ru: cut(label.ru), "pt-BR": cut(label["pt-BR"]) };
}

/** Every sprint by start date, and the current one: the latest that has started; before the first one, the first. */
export async function currentSprint(db: DbExecutor, now: Date) {
  const today = localDate(now);
  const sprints = await db.select().from(schema.sprints).orderBy(asc(schema.sprints.startsOn));
  return { sprints, sprint: sprints.filter((s) => s.startsOn <= today).at(-1) ?? sprints[0] };
}

/** The current sprint's objectives with their key results (Goals, and the partner KR of Partners). */
export async function loadSprintObjectives(db: DbExecutor, now: Date = new Date()): Promise<Objective[]> {
  const { sprint } = await currentSprint(db, now);

  const objectiveRows = sprint
    ? await db
        .select()
        .from(schema.objectives)
        .where(and(isNull(schema.objectives.deletedAt), inArray(schema.objectives.sprintId, [sprint.id])))
        .orderBy(asc(schema.objectives.position))
    : [];
  const allKrRows =
    objectiveRows.length > 0
      ? await db
          .select()
          .from(schema.keyResults)
          .where(
            and(
              isNull(schema.keyResults.deletedAt),
              inArray(
                schema.keyResults.objectiveId,
                objectiveRows.map((o) => o.id),
              ),
            ),
          )
          .orderBy(asc(schema.keyResults.position))
      : [];

  // «Позже» key results wait outside the sprint's scores (B-51b), and so does an objective made only of them.
  const krRows = allKrRows.filter((kr) => !kr.isLater);
  const shown = objectiveRows.filter((o) => {
    const own = allKrRows.filter((kr) => kr.objectiveId === o.id);
    return own.length === 0 || own.some((kr) => !kr.isLater);
  });

  // B-28: a KR bound to a metric shows the value counted from the data; the others their last check-in.
  const metrics =
    sprint && krRows.some((kr) => isBoundMetric(kr.metricBinding))
      ? await boundMetricValues(db, sprint, now)
      : new Map<string, number>();
  const currentOf = (kr: (typeof krRows)[number]) =>
    isBoundMetric(kr.metricBinding) ? (metrics.get(kr.metricBinding) ?? kr.currentValue) : kr.currentValue;

  const objectives: Objective[] = shown.map((o) => {
    const own = krRows.filter((kr) => kr.objectiveId === o.id);
    const score = objectiveScoreBp(own.map((kr) => krScoreBp(kr.unit, currentOf(kr), kr.targetValue)));
    return {
      id: o.id,
      area: bothLanguages(o.areaRu, o.areaPt),
      title: bothLanguages(o.titleRu, o.titlePt),
      score: (score ?? o.scoreBp ?? 0) / 10_000,
      keyResults: own.map((kr) => ({
        id: kr.id,
        label: bothLanguages(kr.labelRu, kr.labelPt),
        current: krScreenValue(kr.unit, currentOf(kr)),
        target: krScreenValue(kr.unit, kr.targetValue),
        unit: kr.unit,
        ...(isBoundMetric(kr.metricBinding) && { bound: true }),
        ...(kr.confidence !== null && { confidence: kr.confidence }),
      })),
    };
  });
  return objectives;
}

/**
 * Goals for one reader (B-11): the owner reads everyone's tasks, every other
 * role only their own (docs/03_screens.md §8 "own tasks"); row-level security
 * on `tasks` (migration 0013) repeats the rule.
 */
export async function loadGoalsData(
  db: DbExecutor,
  scope: RowScope,
  now: Date = new Date(),
): Promise<GoalsData> {
  const week = weekOf(localDate(now));
  const people = await peopleOf(db);
  const objectives = await loadSprintObjectives(db, now);
  const keyResults = objectives.flatMap((o) => o.keyResults);
  const krIds = new Set(keyResults.map((kr) => kr.id));

  // Tasks of this sprint's KRs (or of none) due this week or without a date.
  const taskRows = await db
    .select()
    .from(schema.tasks)
    .where(
      and(
        isNull(schema.tasks.deletedAt),
        seesEveryonesTasks(scope) ? undefined : eq(schema.tasks.assigneeId, scope.personId ?? ""),
      ),
    )
    .orderBy(asc(schema.tasks.createdAt));
  const weekTasks: WeekTask[] = taskRows
    .filter((task) => task.krId === null || krIds.has(task.krId))
    .filter((task) => task.dueDate === null || (task.dueDate >= week.from && task.dueDate <= week.to))
    .map((task) => ({
      id: task.id,
      assigneeId: task.assigneeId,
      title: bothLanguages(task.titleRu, task.titlePt),
      krId: task.krId ?? "",
      status: task.status,
      ...(task.source === "planner_draft" && { source: "planner" as const }),
    }));

  return {
    objectives,
    weekTasks,
    week,
    people,
    assigneeLines: Object.fromEntries(people.map((p) => [p.id, assigneeLine(p)])),
    assigneeInitials: Object.fromEntries(people.map((p) => [p.id, initialsOf(p.displayName.ru)])),
    krShortLabels: Object.fromEntries(keyResults.map((kr) => [kr.id, shortLabel(kr.label)])),
    planner: null,
    overview: await loadGoalsOverview(db, { now, keyResultIds: [...krIds] }),
    source: "db",
  };
}
