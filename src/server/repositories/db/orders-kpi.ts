/**
 * The Orders KPI strip from PostgreSQL (B-06c).
 *
 * - Leads: `leads` whose first message came since Monday 00:00 (São Paulo),
 *   against the same span of last week.
 * - Conversion: the 7-day funnel of `metric_events`, as Metrics (zeros until
 *   the app writes events, B-34).
 * - Paid orders and the average ticket count from the current sprint's first day.
 * - Targets: the current sprint's key results bound to `paid_orders`,
 *   `average_ticket` and the sprint's OMTM; none bound, no target shown.
 */
import { and, count, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { OrdersKpi } from "@/features/orders/kpi";
import type { DbExecutor } from "@/server/audit/types";
import { AVERAGE_TICKET_METRIC, PAID_ORDERS_METRIC } from "@/server/goals/metric-keys";
import { currentSprint, krScreenValue, weekOf } from "./goals";
import { funnelLast7Days } from "./metrics";
import { localDate, localInstant } from "./shared";

const WEEK_MS = 7 * 86_400_000;

async function leadsBetween(db: DbExecutor, from: Date, to: Date): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(schema.leads)
    .where(
      and(
        isNull(schema.leads.deletedAt),
        gte(schema.leads.firstMessageAt, from),
        lt(schema.leads.firstMessageAt, to),
      ),
    );
  return row?.n ?? 0;
}

export async function loadOrdersKpi(db: DbExecutor, now: Date = new Date()): Promise<OrdersKpi> {
  const today = localDate(now);
  const monday = new Date(`${weekOf(today).from}T00:00:00-03:00`);
  const thisWeek = await leadsBetween(db, monday, now);
  const lastWeek = await leadsBetween(
    db,
    new Date(monday.getTime() - WEEK_MS),
    new Date(now.getTime() - WEEK_MS),
  );

  const { sprint } = await currentSprint(db, now);
  const bound = (metric: string | null | undefined) => metric ?? "";
  const metrics = [PAID_ORDERS_METRIC, AVERAGE_TICKET_METRIC, bound(sprint?.omtmMetricKey)].filter(Boolean);
  const krRows = sprint
    ? await db
        .select({
          metric: schema.keyResults.metricBinding,
          unit: schema.keyResults.unit,
          target: schema.keyResults.targetValue,
        })
        .from(schema.keyResults)
        .innerJoin(schema.objectives, eq(schema.objectives.id, schema.keyResults.objectiveId))
        .where(
          and(
            isNull(schema.keyResults.deletedAt),
            eq(schema.keyResults.isLater, false),
            isNull(schema.objectives.deletedAt),
            inArray(schema.objectives.sprintId, [sprint.id]),
            inArray(schema.keyResults.metricBinding, metrics),
          ),
        )
    : [];
  const target = (metric: string | null | undefined) => {
    const row = metric ? krRows.find((r) => r.metric === metric) : undefined;
    return row ? krScreenValue(row.unit, row.target) : null;
  };

  return {
    now: localInstant(now),
    today,
    sprintStart: sprint?.startsOn ?? today,
    leadsThisWeek: { count: thisWeek, changeVsLastWeek: thisWeek - lastWeek },
    funnel7d: await funnelLast7Days(db, now),
    targets: {
      paidOrders: target(PAID_ORDERS_METRIC),
      averageTicketCents: target(AVERAGE_TICKET_METRIC),
      conversionPercent: target(sprint?.omtmMetricKey),
    },
  };
}
