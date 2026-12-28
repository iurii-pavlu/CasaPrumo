/**
 * What each channel cost and brought over a period (C-07), and the averages of
 * an order's margin, for Metrics → «Каналы» and «Юнит-экономика».
 *
 * The channel figures come from the agents' own view, `v_channel_performance`
 * (docs/BACKEND.md §11.1), so the screen and `query_metrics` cannot give two
 * different CACs. The app's login may read it as a member of the agent roles;
 * the view applies the row scope of the transaction, so call these inside
 * `withRowScope`.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { sourceOfCampaign } from "@/features/marketing/campaign-logic";
import type { OrderMarginAverage } from "@/features/metrics/data";
import type { DbExecutor } from "@/server/audit/types";
import { loadAdSync } from "@/server/marketing/ad-spend-read";

export type LeadSource = (typeof schema.leadSource.enumValues)[number];

/** São Paulo days, both included. */
export interface DayRange {
  from: string;
  to: string;
}

/** One lead source over the period; null for the events and orders that name none. */
export interface SourcePerformance {
  source: LeadSource | null;
  /** Null: no spend was entered for a day of the period, which is not R$ 0. */
  spendCents: number | null;
  /**
   * The latest day with spend entered up to the period's end, also one before the period; or the
   * last day a clean automatic read covered (C-20), when days without delivery followed.
   */
  spendThrough: string | null;
  dialogs: number;
  leads: number;
  agreed: number;
  paid: number;
  revenueCents: number;
}

export async function loadSourcePerformance(
  db: DbExecutor,
  { from, to }: DayRange,
): Promise<SourcePerformance[]> {
  const { rows } = await db.execute<{
    source: LeadSource | null;
    spend: string | null;
    through: string | null;
    dialogs: string;
    leads: string;
    agreed: string;
    paid: string;
    revenue: string;
  }>(sql`
    select channel as source,
           sum(spend_cents) filter (where day >= ${from}::date) as spend,
           (max(day) filter (where spend_cents is not null))::text as through,
           coalesce(sum(dialogs) filter (where day >= ${from}::date), 0) as dialogs,
           coalesce(sum(leads) filter (where day >= ${from}::date), 0) as leads,
           coalesce(sum(agreed) filter (where day >= ${from}::date), 0) as agreed,
           coalesce(sum(paid) filter (where day >= ${from}::date), 0) as paid,
           coalesce(sum(revenue_cents) filter (where day >= ${from}::date), 0) as revenue
    from reporting.v_channel_performance
    where day <= ${to}::date
    group by channel
    order by channel`);
  const covered = new Map(
    (await loadAdSync(db, new Date())).flatMap(({ channel, last, leftOut, missing, unlinked }) =>
      last && leftOut === 0 && missing === null && unlinked.length === 0
        ? [[sourceOfCampaign(channel), last.through < to ? last.through : to] as const]
        : [],
    ),
  );
  const through = (source: LeadSource | null, entered: string | null) => {
    const read = source && covered.get(source);
    return entered && read && read > entered ? read : entered;
  };
  return rows.map((r) => ({
    source: r.source,
    spendCents: r.spend === null ? null : Number(r.spend),
    spendThrough: through(r.source, r.through),
    dialogs: Number(r.dialogs),
    leads: Number(r.leads),
    agreed: Number(r.agreed),
    paid: Number(r.paid),
    revenueCents: Number(r.revenue),
  }));
}

/**
 * The average order of the period from the margin snapshots (`order_margins`,
 * §4.5); null when no paid order has one. The owner's alone: the table's row
 * security gives anyone else no row.
 */
export async function loadAverageMargin(
  db: DbExecutor,
  { from, to }: DayRange,
): Promise<OrderMarginAverage | null> {
  const m = schema.orderMargins;
  const part = (key: string) =>
    sql<string>`coalesce(sum((${m.breakdown} ->> ${sql.raw(`'${key}'`)})::bigint), 0)`;
  const [row] = await db
    .select({
      orders: sql<number>`count(*)::int`,
      revenue: sql<string>`coalesce(sum(${m.revenueCents}), 0)`,
      installer: part("installerCents"),
      consumables: part("consumablesCents"),
      travel: part("travelCostCents"),
      tax: part("taxCents"),
      ads: part("adCostCents"),
      margin: sql<string>`coalesce(sum(${m.marginCents}), 0)`,
    })
    .from(m)
    .innerJoin(schema.orders, eq(schema.orders.id, m.orderId))
    .where(
      and(
        isNull(schema.orders.deletedAt),
        eq(schema.orders.status, "paid"),
        sql`(${schema.orders.paidAt} at time zone 'America/Sao_Paulo')::date between ${from}::date and ${to}::date`,
      ),
    );
  if (!row || row.orders === 0) return null;
  const average = (total: string) => Math.round(Number(total) / row.orders);
  return {
    orders: row.orders,
    revenueCents: average(row.revenue),
    installerCents: average(row.installer),
    consumablesCents: average(row.consumables),
    travelCents: average(row.travel),
    taxCents: average(row.tax),
    // Before ads: the CAC stands against it, so an ad cost inside the margin would count twice.
    marginCents: Math.round((Number(row.margin) + Number(row.ads)) / row.orders),
  };
}
