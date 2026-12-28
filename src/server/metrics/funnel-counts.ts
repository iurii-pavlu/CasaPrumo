/**
 * The company's funnel totals between two instants (`from` included, `until`
 * not): how many events of each step. They come from `app_funnel_counts()`
 * (migration 0054) and not from `metric_events`, which a contractor may not
 * read: its rows name every campaign. Goals shows these totals to every role
 * that opens it.
 */
import { sql } from "drizzle-orm";
import type { funnelStage } from "@/db/schema";
import type { DbExecutor } from "@/server/audit/types";

export type FunnelStage = (typeof funnelStage.enumValues)[number];

export async function funnelCounts(
  db: DbExecutor,
  from: Date,
  until: Date,
): Promise<{ stage: FunnelStage; n: number }[]> {
  const { rows } = await db.execute<{ stage: FunnelStage; n: number }>(
    sql`select stage, n from app_funnel_counts(${from.toISOString()}::timestamptz, ${until.toISOString()}::timestamptz)`,
  );
  return rows;
}
