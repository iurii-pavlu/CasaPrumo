/**
 * The demo repositories (B-06a, B-06b, B-06c): the Phase A demo set behind the same
 * interfaces as the database. Used when `CP_DATA_SOURCE` is unset or `demo`
 * (the prototype, the e2e tests, a PC without Docker), so every screen reads
 * one shape whatever the source.
 */
import { adSpendDays } from "@/demo/ad-spend";
import { serviceCases } from "@/demo/cases";
import { clientRecords, orderServices } from "@/demo/clients";
import { company, people } from "@/demo/company";
import {
  accountantPackages,
  financePeriods,
  ledgerEntries,
  nfseByOrder,
  payModels,
  payouts,
  unmatchedPix,
} from "@/demo/finance";
import { demoFirstSteps } from "@/demo/first-steps";
import { objectives } from "@/demo/goals";
import { demoAiVisibility } from "@/demo/ai-visibility";
import { fridayReview, plannerPlan } from "@/demo/goals-planner";
import { assigneeInitials, assigneeLines, krShortLabels, planningWeek, weekTasks } from "@/demo/goals-week";
import { scheduledJobs } from "@/demo/jobs";
import { followUps } from "@/demo/leads";
import { mailingLog, mailingTemplates } from "@/demo/mailing";
import {
  campaigns,
  channelWeeks,
  marketingEvents,
  marketingPeriod,
  siteWeeks,
  socialWeek,
} from "@/demo/marketing";
import {
  cacLimitsCents,
  closedAlerts,
  dataSources,
  experimentOfWeek,
  leadingIndicators,
  metricsAlerts,
  metricsChannels,
  omtm,
  omtmTrend,
  pastExperiments,
  thresholds,
  unitEconomics,
} from "@/demo/metrics";
import { funnel7d } from "@/demo/company";
import { followerWeeks, socialAccounts, socialCalendarStart, socialMedia, socialPosts } from "@/demo/social";
import { clients, orders } from "@/demo/orders";
import { cardLines, clientProfiles, defaultSelectedClientId } from "@/demo/orders-board";
import { clientPartner, partners } from "@/demo/partners";
import { demoCommissions } from "@/features/partners/commissions";
import { quoteStepByOrder, seedRefusalReasons } from "@/demo/price-test";
import { demoPhotoConsents, demoPortfolio } from "@/demo/portfolio";
import { quotes, travelByCity } from "@/demo/quotes";
import { toolRecords } from "@/demo/stock";
import { teamMembers } from "@/demo/team";
import { demoFinanceCalendar, type FinanceData } from "@/features/finance/data";
import { demoGoalsOverview, type GoalsData } from "@/features/goals/data";
import type { FridayReviewData } from "@/features/goals/friday-review-data";
import { orderKrWeekValues } from "@/features/goals/planner-logic";
import { demoOrdersKpi } from "@/features/orders/kpi";
import type { JobsData } from "@/features/jobs/data";
import type { MailingData } from "@/features/mailing/data";
import type { SpendDay } from "@/features/marketing/ad-spend";
import { campaignChannelOf, type CampaignRow } from "@/features/marketing/campaign-logic";
import type { MarketingData } from "@/features/marketing/data";
import type { MetricsData } from "@/features/metrics/data";
import type { OrdersData } from "@/features/orders/data";
import type { PartnersData } from "@/features/partners/data";
import type { QuoteSource } from "@/features/quote/data";
import type { ChannelFigures, ReportSources } from "@/features/reports/builder-logic";
import { lastMonthOf, type ReportCalendar } from "@/features/reports/period";
import type { JournalData } from "@/features/reports/journal-data";
import { journalDays } from "@/features/reports/journal-logic";
import { localDate } from "@/features/backups/logic";
import { auditEvents } from "@/demo/journal";
import { backupRuns } from "@/demo/backups";
import type { SocialData } from "@/features/social/data";
import type { TeamData } from "@/features/team/data";
import type { Repositories } from "./types";

const defaultOrder = orders.find((o) => o.clientId === defaultSelectedClientId && o.status !== "paid");

const ordersData: OrdersData = {
  clients,
  orders,
  defaultOrderNumber: defaultOrder?.number ?? null,
  clientProfiles,
  clientRecords,
  orderServices,
  cases: serviceCases,
  followUps,
  quoteStepByOrder,
  refusalReasons: seedRefusalReasons,
  cardLines,
  campaigns: campaigns.map((c) => ({ code: c.code, name: c.name, channel: campaignChannelOf(c.channel) })),
  people,
  onServer: false,
  payments: {},
  photoConsents: demoPhotoConsents,
};

const jobsData: JobsData = {
  jobs: scheduledJobs,
  people,
  // Older paid orders and today's installer day live only in Jobs (src/demo/jobs.ts).
  orderNumbers: orders.map((o) => o.number),
};

const financeData: FinanceData = {
  ledger: ledgerEntries,
  payouts,
  payModels,
  unmatchedPix,
  nfseByOrder,
  accountantPackages,
  orders,
  clients,
  people,
  calendar: demoFinanceCalendar,
  payments: {},
  onServer: false,
};

const goalsData: GoalsData = {
  objectives,
  weekTasks,
  week: planningWeek,
  people,
  assigneeLines,
  assigneeInitials,
  krShortLabels,
  planner: plannerPlan,
  overview: demoGoalsOverview,
};

/** The Friday review of the demo week: orders-derived values for KR 1–2, stored for the rest (Phase A). */
const fridayReviewData: FridayReviewData = {
  week: fridayReview.week,
  keyResults: objectives.flatMap((o) => o.keyResults),
  values: {
    ...orderKrWeekValues(
      orders,
      company.sprint.startDate,
      fridayReview.week,
      fridayReview.run.ranAt.slice(0, 10),
    ),
    ...fridayReview.krValues,
  },
  tasks: [...new Set(weekTasks.map((t) => t.assigneeId))].map((assigneeId) => {
    const own = weekTasks.filter((t) => t.assigneeId === assigneeId);
    return {
      assigneeId,
      line: assigneeLines[assigneeId] ?? { ru: assigneeId, "pt-BR": assigneeId },
      done: own.filter((t) => t.status === "done").length,
      total: own.length,
    };
  }),
  planner: { run: fridayReview.run, insights: fridayReview.insights },
  source: "demo",
};

const teamData: TeamData = { people, members: teamMembers, payModels, tools: toolRecords };

const partnersData: PartnersData = {
  partners,
  clientPartner,
  orders,
  clients,
  ledger: ledgerEntries,
  // Goals KR5 «Партнёры: дизайнеры и салоны».
  partnersTarget: objectives.flatMap((o) => o.keyResults).find((kr) => kr.id === "kr5")?.target ?? null,
  commissions: demoCommissions(partners, orders, clientPartner),
  onServer: false,
  today: company.today,
};

const mailingData: MailingData = {
  clients,
  orders,
  clientRecords,
  orderServices,
  templates: mailingTemplates,
  archived: [],
  log: mailingLog,
  onServer: false,
  queue: [],
};

/**
 * Metrics of the demo. The database repository counts the funnel, the OMTM, the
 * channels, unit economics (B-34, C-07) and the AI visibility card (C-21) itself
 * and reuses the rest.
 */
export const demoMetricsData: MetricsData = {
  funnel: funnel7d,
  omtm,
  omtmTrend,
  channels: metricsChannels,
  cacLimitsCents,
  alerts: metricsAlerts,
  leading: leadingIndicators,
  aiVisibility: demoAiVisibility,
  experimentOfWeek,
  pastExperiments,
  unitEconomics,
  dataSources,
  thresholds,
  closedAlerts,
};

const demoCampaignRows: CampaignRow[] = campaigns.map((c) => ({
  id: c.code,
  code: c.code,
  name: c.name,
  channel: campaignChannelOf(c.channel),
  cityId: c.cityId,
  contractorId: c.contractorId,
  active: c.status === "active",
  leads: c.leads,
  spendCents: c.spendCents,
  lastSpend: {
    date: marketingPeriod.to,
    savedAt: new Date(`${marketingPeriod.to}T20:00:00-03:00`).toISOString(),
    source: "manual",
  },
}));

const demoSpendDays: SpendDay[] = adSpendDays
  .map(({ code, ...d }) => ({
    ...d,
    campaignId: code,
    conversations: null,
    source: "manual" as const,
    version: 1,
  }))
  .sort((a, b) => b.date.localeCompare(a.date));

/**
 * Channels, site visits and social reach: no tables yet, so both sources serve these. With the
 * database the campaigns and their spend are the real ones (`dbRepositories`, C-01, C-04).
 */
export const demoMarketingData: MarketingData = {
  period: marketingPeriod,
  channelWeeks,
  siteWeeks,
  events: marketingEvents,
  campaigns: demoCampaignRows,
  spendDays: demoSpendDays,
  csvColumns: {},
  contractors: people
    .filter((p) => p.role === "contractor" && p.work?.includes("ads"))
    .map((p) => ({ id: p.id, name: p.displayName, active: true })),
  // Invented: no such number is given out.
  whatsappDigits: "5547900000000",
  onServer: false,
  socialWeek,
};

/** Posts, media, accounts and followers: no tables before Phase D5, so both sources serve these. */
export const demoSocialData: SocialData = {
  posts: socialPosts,
  media: socialMedia,
  accounts: socialAccounts,
  followerWeeks,
  calendarStart: socialCalendarStart,
  period: marketingPeriod,
};

const reportCalendar: ReportCalendar = {
  today: company.today,
  periods: { ...financePeriods, lastMonth: lastMonthOf(company.today) },
  adWeekOnly: true,
};

/** The Marketing week of each channel and city, under the channel names of Metrics. */
const demoChannelFigures: ChannelFigures[] = channelWeeks.map(({ channel, spendCents, ...week }) => ({
  ...week,
  channel: channel === "meta" ? "metaWhatsapp" : channel,
  spendCents,
  spendThrough: spendCents === null ? null : marketingPeriod.to,
}));

/** What the report builder sums in the demo; the ad figures are of the Marketing week alone. */
export const demoReportSources: ReportSources = {
  today: company.today,
  orders,
  clients,
  ledger: ledgerEntries,
  people,
  payouts,
  team: ledgerEntries.flatMap((e) =>
    e.type === "income" && e.orderNumber && e.personId
      ? [{ orderNumber: e.orderNumber, personId: e.personId }]
      : [],
  ),
  channels: demoChannelFigures,
  campaigns: campaigns.map(({ contractorId, channel, ...c }) => ({
    ...c,
    channel: campaignChannelOf(channel),
    spendThrough: marketingPeriod.to,
    contractor: people.find((p) => p.id === contractorId)!.displayName,
  })),
  adWeekOnly: true,
};

/** Журнал и копии in the demo: every demo day at once; the screen filters by day and role. */
function demoJournal(askedDay: string | null): JournalData {
  const days = journalDays(auditEvents);
  const today = localDate(company.now);
  const day =
    askedDay && days.includes(askedDay) ? askedDay : days.includes(today) ? today : (days[0] ?? today);
  return { source: "demo", days, day, events: auditEvents, runs: backupRuns, now: company.now };
}

/** The order, client and seeded quote behind `/orders/quote/<id>` in the demo set. */
export function demoQuoteSource(id: string): QuoteSource | null {
  const order = orders.find((o) => o.number === `#${id}`);
  const client = order && clients.find((c) => c.id === order.clientId);
  if (!order || !client) return null;
  return {
    id,
    order,
    client,
    saved: quotes.find((q) => q.orderNumber === order.number) ?? null,
    travel: travelByCity[order.cityId] ?? null,
  };
}

export const demoRepositories: Repositories = {
  source: "demo",
  orders: { load: async () => ordersData, kpi: async () => demoOrdersKpi },
  jobs: { load: async () => jobsData },
  quotes: {
    ids: async () => orders.map((o) => o.number.replace("#", "")),
    load: async (id) => demoQuoteSource(id),
  },
  finance: { load: async () => financeData },
  goals: {
    load: async () => goalsData,
    review: async () => fridayReviewData,
    steps: async () => demoFirstSteps,
  },
  team: { load: async () => teamData },
  partners: { load: async () => partnersData },
  mailing: { load: async () => mailingData },
  metrics: { load: async () => demoMetricsData },
  marketing: { load: async () => demoMarketingData },
  portfolio: { load: async () => demoPortfolio },
  social: { load: async () => demoSocialData },
  reports: {
    calendar: async () => reportCalendar,
    load: async () => demoReportSources,
    journal: async (day) => demoJournal(day ?? null),
  },
  settings: {
    company: async () => null,
    fuel: async () => null,
    workCalendar: async () => null,
    priceList: async () => null,
    legal: async () => null,
    measurementTemplates: async () => null,
    reviewRules: async () => null,
    serverHealth: async () => null,
    serverUpdates: async () => null,
  },
};
