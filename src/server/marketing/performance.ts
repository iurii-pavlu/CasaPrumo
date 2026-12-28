/**
 * What the channels and campaigns cost and brought, for Marketing (S-16, C-12):
 * last week, the sprint so far and the last 30 days, per channel and city and
 * per campaign. The figures come from `v_channel_performance` (BACKEND §11.1),
 * the view behind Metrics and `query_metrics`, so a CAC has one definition.
 * The view applies the transaction's row scope: call it inside `withRowScope`.
 */
import { sql } from "drizzle-orm";
import type { MetricsChannelId } from "@/demo/metrics";
import type { CityId } from "@/demo/types";
import type { MarketingPeriod } from "@/features/marketing/data";
import {
  addFigures,
  noFigures,
  type ChannelFigures,
  type Figures,
  type MarketingChannel,
} from "@/features/marketing/logic";
import type { DbExecutor } from "@/server/audit/types";
import type { DayRange, LeadSource } from "@/server/metrics/channels";
import { currentSprint, weekOf } from "@/server/repositories/db/goals";
import { channelOfSource } from "@/server/repositories/db/metrics";
import { localDate } from "@/server/repositories/db/shared";

const DAY_MS = 86_400_000;

const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The row of «Каналы» a channel of Metrics is; only Meta has another name there. */
const rowOf = (channel: MetricsChannelId): MarketingChannel =>
  channel === "metaWhatsapp" ? "meta" : channel;

interface PerformanceRow extends Figures {
  source: LeadSource | null;
  campaign: string | null;
  city: CityId | null;
}

async function performanceRows(db: DbExecutor, { from, to }: DayRange): Promise<PerformanceRow[]> {
  const { rows } = await db.execute<Record<string, string | null>>(sql`
    select channel as source, campaign_code as campaign, city,
           sum(spend_cents) filter (where day >= ${from}::date) as spend,
           (max(day) filter (where spend_cents is not null))::text as through,
           coalesce(sum(leads) filter (where day >= ${from}::date), 0) as leads,
           coalesce(sum(quotes) filter (where day >= ${from}::date), 0) as quotes,
           coalesce(sum(paid) filter (where day >= ${from}::date), 0) as paid,
           coalesce(sum(revenue_cents) filter (where day >= ${from}::date), 0) as revenue
    from reporting.v_channel_performance
    where day <= ${to}::date
    group by channel, campaign_code, city`);
  return rows.map((r) => ({
    source: r.source as LeadSource | null,
    campaign: r.campaign,
    city: r.city as CityId | null,
    spendCents: r.spend === null ? null : Number(r.spend),
    spendThrough: r.through,
    leads: Number(r.leads),
    quotes: Number(r.quotes),
    orders: Number(r.paid),
    revenueCents: Number(r.revenue),
  }));
}

/** The rows of one period, added up per channel and city and per campaign. */
export function periodOf(
  id: MarketingPeriod["id"],
  { from, to }: DayRange,
  rows: readonly PerformanceRow[],
): MarketingPeriod {
  const channels = new Map<string, ChannelFigures>();
  const campaigns: Record<string, Figures> = {};
  for (const { source, campaign, city, ...figures } of rows) {
    const channel = rowOf(source ? channelOfSource[source] : "other");
    const key = `${channel}|${city ?? ""}`;
    channels.set(key, { channel, cityId: city, ...addFigures(channels.get(key) ?? noFigures, figures) });
    if (campaign !== null) campaigns[campaign] = addFigures(campaigns[campaign] ?? noFigures, figures);
  }
  return { id, from, to, channels: [...channels.values()], campaigns };
}

/** Last week (Monday to Sunday), the sprint so far once it has started, and the last 30 days. */
export async function loadMarketingPeriods(
  db: DbExecutor,
  now: Date,
): Promise<[MarketingPeriod, ...MarketingPeriod[]]> {
  const today = localDate(now);
  const load = async (id: MarketingPeriod["id"], range: DayRange) =>
    periodOf(id, range, await performanceRows(db, range));

  const monday = weekOf(today).from;
  const lastWeek = await load("lastWeek", { from: addDays(monday, -7), to: addDays(monday, -1) });
  const { sprint } = await currentSprint(db, now);
  const sprintSoFar =
    sprint && sprint.startsOn <= today
      ? [await load("sprint", { from: sprint.startsOn, to: sprint.endsOn < today ? sprint.endsOn : today })]
      : [];
  return [lastWeek, ...sprintSoFar, await load("days30", { from: addDays(today, -29), to: today })];
}
