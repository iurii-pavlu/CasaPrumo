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
import type { OrderMarginAverage } from "@/features/metrics/data";
import type { DbExecutor } from "@/server/audit/types";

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
  /** The latest day with spend entered up to the period's end, also one before the period. */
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
  return rows.map((r) => ({
    source: r.source,
    spendCents: r.spend === null ? null : Number(r.spend),
    spendThrough: r.through,
    dialogs: Number(r.dialogs),
    leads: Number(r.leads),
    agreed: Number(r.agreed),
    paid: Number(r.paid),
    revenueCents: Number(r.revenue),
  }));
}

/** One channel × campaign code × city over the period, for the report builder (C-18). */
export interface CampaignPerformance {
  source: LeadSource | null;
  /** The campaign's code; null for what came by none. */
  code: string | null;
  /** City slug; null for a campaign of every city and an event whose city is not known. */
  city: string | null;
  spendCents: number | null;
  spendThrough: string | null;
  leads: number;
  quotes: number;
  paid: number;
  revenueCents: number;
}

/** The figures of `loadSourcePerformance`, from the same view, kept apart by campaign and city. */
export async function loadCampaignPerformance(
  db: DbExecutor,
  { from, to }: DayRange,
): Promise<CampaignPerformance[]> {
  const { rows } = await db.execute<Record<string, string | null>>(sql`
    select channel as source, campaign_code as code, city,
           sum(spend_cents) filter (where day >= ${from}::date) as spend,
           (max(day) filter (where spend_cents is not null))::text as through,
           coalesce(sum(leads) filter (where day >= ${from}::date), 0) as leads,
           coalesce(sum(quotes) filter (where day >= ${from}::date), 0) as quotes,
           coalesce(sum(paid) filter (where day >= ${from}::date), 0) as paid,
           coalesce(sum(revenue_cents) filter (where day >= ${from}::date), 0) as revenue
    from reporting.v_channel_performance
    where day <= ${to}::date
    group by channel, campaign_code, city
    order by channel, campaign_code, city`);
  return rows.map((r) => ({
    source: r.source as LeadSource | null,
    code: r.code,
    city: r.city,
    spendCents: r.spend === null ? null : Number(r.spend),
    spendThrough: r.through,
    leads: Number(r.leads),
    quotes: Number(r.quotes),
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
