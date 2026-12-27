/**
 * Current values of the metrics a key result can be bound to (B-28,
 * `key_results.metric_binding`, BACKEND §2, §20.1), counted from the data of
 * the sprint so far, in the KR's stored unit. A bound KR always shows this
 * value; a KR with no binding (or an unknown key) keeps the value of its last
 * check-in.
 *
 * - `paid_orders`: orders paid since the sprint's first day (São Paulo
 *   midnight), as the Orders KPI «Оплачено за спринт».
 * - `average_ticket`: their average final amount, centavos, rounded.
 * - `lead_to_agreed_quote`: agreed quotes per lead from `metric_events`
 *   since the sprint started, basis points (2500 = 25%), the same counts as
 *   the funnel line under its objective; 0 with no lead yet. A dialog that never became a lead (the
 *   bot) does not count, as on Metrics (BACKEND §20.1).
 * - `five_star_reviews`: 5★ reviews received since the sprint started.
 * - `active_partners`: partners whose status is active now.
 */
import { and, avg, count, eq, gte, isNull, lt, lte } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { DbExecutor } from "@/server/audit/types";
import { funnelOf } from "@/server/repositories/db/metrics";
import {
  ACTIVE_PARTNERS_METRIC,
  AVERAGE_TICKET_METRIC,
  FIVE_STAR_REVIEWS_METRIC,
  LEAD_TO_AGREED_QUOTE_METRIC,
  PAID_ORDERS_METRIC,
} from "./metric-keys";

export const BOUND_METRICS = [
  PAID_ORDERS_METRIC,
  AVERAGE_TICKET_METRIC,
  LEAD_TO_AGREED_QUOTE_METRIC,
  FIVE_STAR_REVIEWS_METRIC,
  ACTIVE_PARTNERS_METRIC,
] as const;

export type BoundMetric = (typeof BOUND_METRICS)[number];

export function isBoundMetric(key: string | null | undefined): key is BoundMetric {
  return (BOUND_METRICS as readonly string[]).includes(key ?? "");
}

/** The sprint's first moment: its first day at São Paulo midnight. */
export const sprintStartInstant = (startsOn: string) => new Date(`${startsOn}T00:00:00-03:00`);

/** The value of each bound metric from `startsOn` up to `now`, in stored units. */
export async function boundMetricValues(
  db: DbExecutor,
  startsOn: string,
  now: Date,
  keys: readonly BoundMetric[] = BOUND_METRICS,
): Promise<Map<BoundMetric, number>> {
  const from = sprintStartInstant(startsOn);
  const values = new Map<BoundMetric, number>();
  const want = new Set(keys);

  if (want.has(PAID_ORDERS_METRIC) || want.has(AVERAGE_TICKET_METRIC)) {
    const [paid] = await db
      .select({ n: count(), avgCents: avg(schema.orders.finalAmountCents) })
      .from(schema.orders)
      .where(
        and(
          eq(schema.orders.status, "paid"),
          isNull(schema.orders.deletedAt),
          gte(schema.orders.paidAt, from),
          lte(schema.orders.paidAt, now),
        ),
      );
    values.set(PAID_ORDERS_METRIC, paid?.n ?? 0);
    values.set(AVERAGE_TICKET_METRIC, paid?.avgCents ? Math.round(Number(paid.avgCents)) : 0);
  }
  if (want.has(LEAD_TO_AGREED_QUOTE_METRIC)) {
    const funnel = funnelOf(
      await db
        .select({ stage: schema.metricEvents.stage, n: count() })
        .from(schema.metricEvents)
        .where(and(gte(schema.metricEvents.ts, from), lt(schema.metricEvents.ts, now)))
        .groupBy(schema.metricEvents.stage),
    );
    values.set(
      LEAD_TO_AGREED_QUOTE_METRIC,
      funnel.leads > 0 ? Math.round((funnel.agreed * 10_000) / funnel.leads) : 0,
    );
  }
  if (want.has(FIVE_STAR_REVIEWS_METRIC)) {
    const [reviews] = await db
      .select({ n: count() })
      .from(schema.reviews)
      .where(
        and(
          eq(schema.reviews.rating, 5),
          isNull(schema.reviews.deletedAt),
          gte(schema.reviews.receivedAt, from),
          lte(schema.reviews.receivedAt, now),
        ),
      );
    values.set(FIVE_STAR_REVIEWS_METRIC, reviews?.n ?? 0);
  }
  if (want.has(ACTIVE_PARTNERS_METRIC)) {
    const [partners] = await db
      .select({ n: count() })
      .from(schema.partners)
      .where(and(eq(schema.partners.status, "active"), isNull(schema.partners.deletedAt)));
    values.set(ACTIVE_PARTNERS_METRIC, partners?.n ?? 0);
  }
  return values;
}
