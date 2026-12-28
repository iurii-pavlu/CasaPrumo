/**
 * Key results of the sprint running today that are behind a straight-line pace
 * through it: the risks of the morning digest (B-33) and of Marketing's events
 * (C-12). A key result bound to a metric is counted from the data, as on Goals;
 * the others stand at their last check-in. «Позже» results are left out.
 */
import { sql } from "drizzle-orm";
import { FULL_SCORE_BP, krScoreBp } from "@/features/goals/scoring";
import type { DbExecutor } from "@/server/audit/types";
import { boundMetricValues, isBoundMetric, sprintStartInstant } from "./metric-values";

const DAY_MS = 86_400_000;

export interface KrBehind {
  id: string;
  labelRu: string;
  labelPt: string;
  /** `key_results.metric_binding`. */
  metric: string | null;
  /** In the key result's stored unit. */
  current: number;
  target: number;
  scoreBp: number;
  expectedBp: number;
  /** The sprint's last day, ISO date. */
  endsOn: string;
}

/** `day`: the São Paulo day of `at`. Runs under the caller's row scope. */
export async function keyResultsBehind(tx: DbExecutor, day: string, at: Date): Promise<KrBehind[]> {
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    select k.id, k.label_ru, k.label_pt, k.unit, k.current_value, k.target_value, k.metric_binding,
           s.starts_on::text as starts_on, s.ends_on::text as ends_on
    from key_results k
    join objectives ob on ob.id = k.objective_id
    join sprints s on s.id = ob.sprint_id
    where k.deleted_at is null and ob.deleted_at is null and not k.is_later
      and s.starts_on <= ${day}::date and s.ends_on >= ${day}::date
    order by ob.position, k.position`);
  const counted = rows.some((r) => isBoundMetric(r.metric_binding as string | null))
    ? await boundMetricValues(
        tx,
        { startsOn: String(rows[0]!.starts_on), endsOn: String(rows[0]!.ends_on) },
        at,
      )
    : new Map<string, number>();
  const today = sprintStartInstant(day).getTime();
  return rows.flatMap((r) => {
    const starts = sprintStartInstant(String(r.starts_on)).getTime();
    const ends = sprintStartInstant(String(r.ends_on)).getTime() + DAY_MS;
    const expectedBp = Math.round(((today - starts) / (ends - starts)) * FULL_SCORE_BP);
    const current = counted.get(String(r.metric_binding)) ?? Number(r.current_value ?? 0);
    const target = Number(r.target_value ?? 0);
    const scoreBp = krScoreBp(r.unit as Parameters<typeof krScoreBp>[0], current, target);
    if (scoreBp >= expectedBp) return [];
    return [
      {
        id: String(r.id),
        labelRu: String(r.label_ru ?? r.label_pt),
        labelPt: String(r.label_pt ?? r.label_ru),
        metric: r.metric_binding as string | null,
        current,
        target,
        scoreBp,
        expectedBp,
        endsOn: String(r.ends_on),
      },
    ];
  });
}
