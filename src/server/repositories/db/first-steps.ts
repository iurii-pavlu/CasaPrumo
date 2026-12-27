/**
 * «Первые шаги» from PostgreSQL (B-51c): every sprint with its objectives and
 * key results, values and scores computed as on Goals (`goals.ts`), the done
 * marks and each sprint's progress included. Who may read it is decided by the
 * caller (`db/index.ts`): the owner and a manager.
 */
import { asc, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { FirstStepsData } from "@/features/goals/first-steps-data";
import { isDone, sprintProgress, sprintTitle } from "@/features/goals/first-steps-logic";
import { krScoreBp, objectiveScoreBp } from "@/features/goals/scoring";
import type { DbExecutor } from "@/server/audit/types";
import { boundMetricValues, isBoundMetric } from "@/server/goals/metric-values";
import { bothLanguages, krScreenValue } from "./goals";
import { localDate } from "./shared";

export async function loadFirstSteps(db: DbExecutor, now: Date = new Date()): Promise<FirstStepsData> {
  const sprints = await db.select().from(schema.sprints).orderBy(asc(schema.sprints.startsOn));
  const objectives = await db
    .select()
    .from(schema.objectives)
    .where(isNull(schema.objectives.deletedAt))
    .orderBy(asc(schema.objectives.position));
  const keyResults = await db
    .select()
    .from(schema.keyResults)
    .where(isNull(schema.keyResults.deletedAt))
    .orderBy(asc(schema.keyResults.position));

  const shown = [];
  for (const sprint of sprints) {
    const own = objectives.filter((o) => o.sprintId === sprint.id);
    const krs = keyResults.filter((kr) => own.some((o) => o.id === kr.objectiveId));
    const metrics = krs.some((kr) => isBoundMetric(kr.metricBinding))
      ? await boundMetricValues(db, sprint, now)
      : new Map<string, number>();
    const currentOf = (kr: (typeof krs)[number]) =>
      isBoundMetric(kr.metricBinding) ? (metrics.get(kr.metricBinding) ?? kr.currentValue) : kr.currentValue;

    const steps = own.map((o) => {
      const rows = krs.filter((kr) => kr.objectiveId === o.id);
      const scoreBp = objectiveScoreBp(
        rows.filter((kr) => !kr.isLater).map((kr) => krScoreBp(kr.unit, currentOf(kr), kr.targetValue)),
      );
      return {
        id: o.id,
        area: bothLanguages(o.areaRu, o.areaPt),
        title: bothLanguages(o.titleRu, o.titlePt),
        texts: { ru: o.titleRu ?? "", pt: o.titlePt ?? "" },
        score: (scoreBp ?? o.scoreBp ?? 0) / 10_000,
        keyResults: rows.map((kr) => ({
          id: kr.id,
          label: bothLanguages(kr.labelRu, kr.labelPt),
          texts: { ru: kr.labelRu ?? "", pt: kr.labelPt ?? "" },
          current: krScreenValue(kr.unit, currentOf(kr)),
          target: krScreenValue(kr.unit, kr.targetValue),
          unit: kr.unit,
          metric: isBoundMetric(kr.metricBinding) ? kr.metricBinding : null,
          later: kr.isLater,
          done: isDone({ current: currentOf(kr), target: kr.targetValue, later: kr.isLater }),
          ...(isBoundMetric(kr.metricBinding) && { bound: true }),
          ...(kr.confidence !== null && { confidence: kr.confidence }),
        })),
      };
    });
    shown.push({
      id: sprint.id,
      title: sprintTitle(sprint.name),
      name: sprint.name,
      startsOn: sprint.startsOn,
      endsOn: sprint.endsOn,
      preparation: sprint.isPreparation,
      progress: sprintProgress(steps),
      objectives: steps,
    });
  }
  return { today: localDate(now), sprints: shown, source: "db" };
}
