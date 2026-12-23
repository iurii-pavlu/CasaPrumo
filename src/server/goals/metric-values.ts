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
 * - `lead_to_agreed_quote`: agreed quotes per contact from `metric_events`
 *   since the sprint started, basis points (2500 = 25%), the same counts as
 *   the funnel line under its objective; 0 with no contact yet.
 * - `five_star_reviews`: 5★ reviews received since the sprint started.
 * - `active_partners`: partners whose status is active now.
 * - `listed_partners`: partners entered by then, any status.
 * - `ig_ads_leads`: leads from Instagram Ads since the sprint started, repeats left out.
 *
 * A finished sprint stops counting at the end of its last day (B-51b), so the
 * next sprint's orders never move it. Only `active_partners` stays as of now:
 * the database keeps no history of a partner's status.
 */
import { and, avg, count, eq, gte, inArray, isNull, lt, lte, ne } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { DbExecutor } from "@/server/audit/types";
import {
  ACTIVE_PARTNERS_METRIC,
  AVERAGE_TICKET_METRIC,
  FIVE_STAR_REVIEWS_METRIC,
  IG_ADS_LEADS_METRIC,
  LEAD_TO_AGREED_QUOTE_METRIC,
  LISTED_PARTNERS_METRIC,
  PAID_ORDERS_METRIC,
} from "./metric-keys";

export const BOUND_METRICS = [
  PAID_ORDERS_METRIC,
  AVERAGE_TICKET_METRIC,
  LEAD_TO_AGREED_QUOTE_METRIC,
  FIVE_STAR_REVIEWS_METRIC,
  ACTIVE_PARTNERS_METRIC,
  LISTED_PARTNERS_METRIC,
  IG_ADS_LEADS_METRIC,
] as const;

export type BoundMetric = (typeof BOUND_METRICS)[number];

/** The unit each metric is counted in: a key result bound to it has this unit (B-51b). */
export const METRIC_UNITS: Readonly<Record<BoundMetric, "count" | "percent" | "moneyCents">> = {
  paid_orders: "count",
  average_ticket: "moneyCents",
  lead_to_agreed_quote: "percent",
  five_star_reviews: "count",
  active_partners: "count",
  listed_partners: "count",
  ig_ads_leads: "count",
};

export function isBoundMetric(key: string | null | undefined): key is BoundMetric {
  return (BOUND_METRICS as readonly string[]).includes(key ?? "");
}

/** The sprint's first moment: its first day at São Paulo midnight. */
export const sprintStartInstant = (startsOn: string) => new Date(`${startsOn}T00:00:00-03:00`);

const DAY_MS = 86_400_000;

/** Up to when a sprint counts: now, or the last moment of its last day once it is over. */
export function sprintCountsUntil(endsOn: string, now: Date): Date {
  const last = new Date(sprintStartInstant(endsOn).getTime() + DAY_MS - 1);
  return last < now ? last : now;
}

/** The value of each bound metric from the sprint's first day up to `at` (at most its last day), in stored units. */
export async function boundMetricValues(
  db: DbExecutor,
  sprint: { startsOn: string; endsOn: string },
  at: Date,
  keys: readonly BoundMetric[] = BOUND_METRICS,
): Promise<Map<BoundMetric, number>> {
  const from = sprintStartInstant(sprint.startsOn);
  const until = sprintCountsUntil(sprint.endsOn, at);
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
          lte(schema.orders.paidAt, until),
        ),
      );
    values.set(PAID_ORDERS_METRIC, paid?.n ?? 0);
    values.set(AVERAGE_TICKET_METRIC, paid?.avgCents ? Math.round(Number(paid.avgCents)) : 0);
  }
  if (want.has(LEAD_TO_AGREED_QUOTE_METRIC)) {
    // The steps «dialogs» and «agreed» of the funnel (`funnelOf`). Counted here: the worker reads this
    // file for the morning digest, and the screens' repositories do not load in plain Node.
    const steps = await db
      .select({ stage: schema.metricEvents.stage, n: count() })
      .from(schema.metricEvents)
      .where(
        and(
          inArray(schema.metricEvents.stage, ["dialog_started", "quote_accepted"]),
          gte(schema.metricEvents.ts, from),
          lt(schema.metricEvents.ts, until),
        ),
      )
      .groupBy(schema.metricEvents.stage);
    const events = (stage: string) => steps.find((s) => s.stage === stage)?.n ?? 0;
    const dialogs = events("dialog_started");
    values.set(
      LEAD_TO_AGREED_QUOTE_METRIC,
      dialogs > 0 ? Math.round((events("quote_accepted") * 10_000) / dialogs) : 0,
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
          lte(schema.reviews.receivedAt, until),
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
  if (want.has(LISTED_PARTNERS_METRIC)) {
    const [partners] = await db
      .select({ n: count() })
      .from(schema.partners)
      .where(and(isNull(schema.partners.deletedAt), lte(schema.partners.createdAt, until)));
    values.set(LISTED_PARTNERS_METRIC, partners?.n ?? 0);
  }
  if (want.has(IG_ADS_LEADS_METRIC)) {
    const [leads] = await db
      .select({ n: count() })
      .from(schema.leads)
      .where(
        and(
          eq(schema.leads.source, "ig_ads"),
          ne(schema.leads.status, "duplicate"),
          isNull(schema.leads.deletedAt),
          gte(schema.leads.firstMessageAt, from),
          lte(schema.leads.firstMessageAt, until),
        ),
      );
    values.set(IG_ADS_LEADS_METRIC, leads?.n ?? 0);
  }
  return values;
}
