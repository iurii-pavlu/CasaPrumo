/**
 * OKR scoring (B-28, PLANNER_DEV §5 Goals "scoring 0.0–1.0"): pure, shared by
 * the server and the screen. Scores are basis points of 1.0 (6400 = 0.64).
 *
 * - A key result scores its share of the target, capped at 1.0: 7 of 25 paid
 *   orders is 0.28, R$ 812 against R$ 750 is 1.0. A yes/no result is 1.0 when
 *   done. A target of 0 is reached by any value.
 * - An objective scores the average of its key results.
 *
 * Values are in the KR's stored unit (a count, basis points for a percent,
 * centavos for money, 0/1 for yes/no); the ratio is the same in any unit.
 */
import type { KeyResult } from "@/demo/types";

export const FULL_SCORE_BP = 10_000;

/** Score of a key result, 0–10000. */
export function krScoreBp(unit: KeyResult["unit"], current: number, target: number): number {
  if (unit === "boolean") return target <= 0 || current >= 1 ? FULL_SCORE_BP : 0;
  if (target <= 0) return FULL_SCORE_BP;
  return Math.min(FULL_SCORE_BP, Math.max(0, Math.round((current * FULL_SCORE_BP) / target)));
}

/** Score of an objective: the average of its key results, or null with none. */
export function objectiveScoreBp(krScores: readonly number[]): number | null {
  if (krScores.length === 0) return null;
  return Math.round(krScores.reduce((sum, s) => sum + s, 0) / krScores.length);
}
