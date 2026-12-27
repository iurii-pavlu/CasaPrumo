/**
 * The metric registry in the database (C-11, docs/BACKEND.md §20.1): the rows
 * of `metric_definitions`, written by the migrations and equal to
 * `src/features/metrics/definitions.ts`.
 */
import { asc } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { MetricDefinition } from "@/features/metrics/definitions";
import type { DbExecutor } from "@/server/audit/types";

type Row = typeof schema.metricDefinitions.$inferSelect;

/** The table's row of a definition (demo seed, tests). */
export function definitionRow(m: MetricDefinition): Row {
  return {
    key: m.key,
    nameRu: m.name.ru,
    namePt: m.name["pt-BR"],
    formulaView: m.formulaView,
    unit: m.unit,
    goodDirection: m.goodDirection,
    aarrrStage: m.stage,
    leading: m.leading,
    target: m.target,
    minN: m.minN,
    ownerOnly: m.ownerOnly,
  };
}

/**
 * The definitions the reader may see. Call it inside `withRowScope`: row-level
 * security gives the margin's and the profit's rows to the owner alone, a
 * manager the others, anyone else none.
 */
export async function loadMetricDefinitions(db: DbExecutor): Promise<MetricDefinition[]> {
  const rows = await db.select().from(schema.metricDefinitions).orderBy(asc(schema.metricDefinitions.key));
  return rows.map((r) => ({
    key: r.key,
    name: { ru: r.nameRu, "pt-BR": r.namePt },
    formulaView: r.formulaView,
    unit: r.unit,
    goodDirection: r.goodDirection,
    stage: r.aarrrStage,
    leading: r.leading,
    target: r.target,
    minN: r.minN,
    ownerOnly: r.ownerOnly,
  }));
}
