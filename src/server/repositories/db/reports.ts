/**
 * Report builder sources from PostgreSQL (S-22, B-06c, C-18). A report sums the
 * same rows as the screen it overlaps: the money reports read Finance's own data
 * (`loadFinanceData`), the ad reports the view behind Metrics
 * (`v_channel_performance`). Only what the asked report needs is read.
 */
import { asc, eq, isNotNull, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { CityId } from "@/demo/types";
import {
  addAdFigures,
  type CampaignFigures,
  type ChannelFigures,
  type ReportDetail,
  type ReportSources,
  type ReportSpec,
} from "@/features/reports/builder-logic";
import { lastMonthOf, type ReportCalendar } from "@/features/reports/period";
import type { DbExecutor } from "@/server/audit/types";
import { loadCampaignPerformance, type CampaignPerformance } from "@/server/metrics/channels";
import { loadFinanceData } from "./finance";
import { loadFinanceCalendar } from "./finance-calendar";
import { channelOfSource } from "./metrics";
import { citySlugs, localDate, orderNumber, typed } from "./shared";

/** The Finance periods and the month before. */
export async function loadReportCalendar(db: DbExecutor, now: Date): Promise<ReportCalendar> {
  const { today, periods } = await loadFinanceCalendar(db, now, undefined);
  return { today, periods: { ...periods, lastMonth: lastMonthOf(today) }, adWeekOnly: false };
}

const figuresOf = (r: CampaignPerformance) => ({
  spendCents: r.spendCents,
  spendThrough: r.spendThrough,
  leads: r.leads,
  quotes: r.quotes,
  orders: r.paid,
  revenueCents: r.revenueCents,
});

/** The people on the team of each paid order (as Team counts an installer's orders). */
async function loadTeams(db: DbExecutor): Promise<ReportSources["team"]> {
  const rows = await db
    .select({ number: schema.orders.number, personId: schema.orderInstallers.userId })
    .from(schema.orderInstallers)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.orderInstallers.orderId))
    .where(isNull(schema.orders.deletedAt));
  return rows.map((r) => ({ orderNumber: orderNumber(r.number), personId: r.personId }));
}

/** The campaigns that a contractor runs, with their figures. */
async function loadContractorCampaigns(
  db: DbExecutor,
  rows: readonly CampaignPerformance[],
): Promise<CampaignFigures[]> {
  const slugs = await citySlugs(db);
  const campaigns = await db
    .select({ campaign: schema.campaigns, contractor: schema.users.name })
    .from(schema.campaigns)
    .innerJoin(schema.users, eq(schema.users.id, schema.campaigns.contractorId))
    .where(isNotNull(schema.campaigns.contractorId))
    .orderBy(asc(schema.users.name), asc(schema.campaigns.code));
  return campaigns.map(({ campaign: c, contractor }) => ({
    code: c.code,
    name: c.name,
    channel: c.channel,
    cityId: c.cityId === null ? null : (slugs.get(c.cityId) ?? null),
    status: c.active ? "active" : "closed",
    contractor: typed(contractor),
    ...addAdFigures(rows.filter((r) => r.code === c.code).map(figuresOf)),
  }));
}

/** Call it inside `withRowScope`: every row is read under the reader's row scope. */
export async function loadReportSources(
  db: DbExecutor,
  { type, range }: Pick<ReportSpec, "type" | "range">,
  detail: ReportDetail,
  now: Date = new Date(),
): Promise<ReportSources> {
  const none: ReportSources = {
    today: localDate(now),
    orders: [],
    clients: [],
    ledger: [],
    people: [],
    payouts: [],
    team: [],
    channels: [],
    campaigns: [],
  };
  if (type === "ads" || type === "contractors") {
    const rows = await loadCampaignPerformance(db, range);
    if (type === "contractors") return { ...none, campaigns: await loadContractorCampaigns(db, rows) };
    const channels = rows.map((r): ChannelFigures => ({
      channel: r.source ? channelOfSource[r.source] : "other",
      cityId: r.city as CityId | null,
      ...figuresOf(r),
    }));
    return { ...none, channels };
  }
  const { orders, clients, ledger, people, payouts } = await loadFinanceData(db, now);
  return {
    ...none,
    orders,
    clients,
    ledger,
    people,
    payouts,
    team: type === "installers" && detail.installerOrders ? await loadTeams(db) : [],
  };
}
