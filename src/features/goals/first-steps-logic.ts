/** Pure helpers of «Первые шаги» (B-51c); unit-tested in first-steps-logic.test.ts. */
import type { KeyResult, LocalizedText } from "@/demo/types";
import { METRIC_UNITS, type BoundMetric } from "@/server/goals/metric-keys";
import type { StepKeyResult, StepObjective, StepSprint } from "./first-steps-data";
import { averageScore, parseCheckInValue } from "./logic";

type Unit = KeyResult["unit"];

/** A key result is done when its target is reached. */
export function isDone(kr: Pick<KeyResult, "current" | "target">): boolean {
  return kr.current >= kr.target;
}

/** An objective made only of «later» key results: outside the sprint's progress. */
export function isLaterObjective(objective: Pick<StepObjective, "keyResults">): boolean {
  return objective.keyResults.length > 0 && objective.keyResults.every((kr) => kr.later);
}

/** Done key results out of those that count now. */
export function doneOf(keyResults: readonly StepKeyResult[]): { done: number; total: number } {
  const counted = keyResults.filter((kr) => !kr.later);
  return { done: counted.filter(isDone).length, total: counted.length };
}

/** Whole percent of a 0–1 score; 100 only when everything is reached. */
export function percentOf(score: number): number {
  return Math.min(100, Math.floor(score * 100 + 1e-9));
}

/** A sprint's progress, 0–1: the average of its objectives, the figure Goals shows as the OKR score. */
export function sprintScore(sprint: Pick<StepSprint, "objectives">): number {
  return averageScore(sprint.objectives.filter((o) => !isLaterObjective(o)).map((o) => o.score));
}

export type SprintPhase = "now" | "ahead" | "over";

export function sprintPhase(sprint: Pick<StepSprint, "startsOn" | "endsOn">, today: string): SprintPhase {
  if (sprint.endsOn < today) return "over";
  return sprint.startsOn > today ? "ahead" : "now";
}

/** What is under way first, then what is ahead, then the finished ones, the latest first. */
export function inReadingOrder(sprints: readonly StepSprint[], today: string): StepSprint[] {
  const over = sprints.filter((s) => sprintPhase(s, today) === "over");
  const open = sprints.filter((s) => sprintPhase(s, today) !== "over");
  const byStart = (a: StepSprint, b: StepSprint) => a.startsOn.localeCompare(b.startsOn);
  return [...open.sort(byStart), ...over.sort(byStart).reverse()];
}

/** «Подготовка» and «Спринт 2», the plan's names, in both languages; any other name as typed. */
export function sprintTitle(name: string): LocalizedText {
  if (name === "Подготовка") return { ru: name, "pt-BR": "Preparação" };
  const numbered = /^Спринт (\d+)$/.exec(name);
  return { ru: name, "pt-BR": numbered ? `Sprint ${numbered[1]}` : name };
}

/** The target as typed, in the stored unit (centavos, basis points); null when it cannot be one. */
export function targetFromInput(unit: Unit, input: string): number | null {
  if (unit === "boolean") return 1;
  if (!input.trim()) return null;
  const typed = parseCheckInValue({ unit }, input);
  if (typed === null || typed < 1) return null;
  if (unit !== "percent") return typed;
  return typed <= 100 ? typed * 100 : null;
}

/** The target of a key result as the form shows it: reais for money, a plain number otherwise. */
export function targetToInput(kr: Pick<KeyResult, "unit" | "target">): string {
  const shown = kr.unit === "moneyCents" ? kr.target / 100 : kr.target;
  return String(shown).replace(".", ",");
}

/** The unit a metric is counted in; null for «I mark it myself». */
export function unitOfMetric(metric: string | null): Unit | null {
  return metric !== null && metric in METRIC_UNITS ? METRIC_UNITS[metric as BoundMetric] : null;
}
