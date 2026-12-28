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
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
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

/** The exact sums of the margin snapshots of the orders paid on one São Paulo day in one city. */
export interface MarginDay {
  day: string;
  cityId: string | null;
  /** Orders with a snapshot. */
  orders: number;
  revenueCents: number;
  installerCents: number;
  consumablesCents: number;
  travelCents: number;
  taxCents: number;
  /** Before ads: the CAC stands against it, so an ad cost inside the margin would count twice. */
  marginCents: number;
}

/**
 * The margin snapshots (`order_margins`, §4.5) of the orders paid in the
 * period. The owner's and the server's alone: the table's row security gives
 * anyone else no row.
 */
export async function loadMarginDays(db: DbExecutor, { from, to }: DayRange): Promise<MarginDay[]> {
  const m = schema.orderMargins;
  const o = schema.orders;
  const total = (value: SQL) => sql<string>`coalesce(sum(${value}), 0)`.mapWith(Number);
  const part = (key: string) => sql`(${m.breakdown} ->> ${sql.raw(`'${key}'`)})::bigint`;
  const day = sql<string>`(${o.paidAt} at time zone 'America/Sao_Paulo')::date::text`;
  return db
    .select({
      day,
      cityId: o.cityId,
      orders: sql<number>`count(*)::int`,
      revenueCents: total(sql`${m.revenueCents}`),
      installerCents: total(part("installerCents")),
      consumablesCents: total(part("consumablesCents")),
      travelCents: total(part("travelCostCents")),
      taxCents: total(part("taxCents")),
      marginCents: total(sql`${m.marginCents} + coalesce(${part("adCostCents")}, 0)`),
    })
    .from(m)
    .innerJoin(o, eq(o.id, m.orderId))
    .where(
      and(
        isNull(o.deletedAt),
        eq(o.status, "paid"),
        sql`(${o.paidAt} at time zone 'America/Sao_Paulo')::date between ${from}::date and ${to}::date`,
      ),
    )
    .groupBy(day, o.cityId);
}

/** The average order of the period from the margin snapshots; null when no paid order has one. */
export async function loadAverageMargin(db: DbExecutor, range: DayRange): Promise<OrderMarginAverage | null> {
  const days = await loadMarginDays(db, range);
  const orders = days.reduce((total, d) => total + d.orders, 0);
  if (orders === 0) return null;
  const average = (key: Exclude<keyof MarginDay, "day" | "cityId" | "orders">) =>
    Math.round(days.reduce((total, d) => total + d[key], 0) / orders);
  return {
    orders,
    revenueCents: average("revenueCents"),
    installerCents: average("installerCents"),
    consumablesCents: average("consumablesCents"),
    travelCents: average("travelCents"),
    taxCents: average("taxCents"),
    marginCents: average("marginCents"),
  };
}
