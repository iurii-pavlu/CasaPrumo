/**
 * The demo repositories (B-06a, B-06b): the Phase A demo set behind the same
 * interfaces as the database. Used when `CP_DATA_SOURCE` is unset or `demo`
 * (the prototype, the e2e tests, a PC without Docker), so every screen reads
 * one shape whatever the source.
 */
import { serviceCases } from "@/demo/cases";
import { clientRecords, orderServices } from "@/demo/clients";
import { people } from "@/demo/company";
import {
  accountantPackages,
  ledgerEntries,
  nfseByOrder,
  payModels,
  payouts,
  unmatchedPix,
} from "@/demo/finance";
import { objectives } from "@/demo/goals";
import { plannerPlan } from "@/demo/goals-planner";
import { assigneeInitials, assigneeLines, krShortLabels, planningWeek, weekTasks } from "@/demo/goals-week";
import { scheduledJobs } from "@/demo/jobs";
import { followUps } from "@/demo/leads";
import { clients, orders } from "@/demo/orders";
import { cardLines, clientProfiles, defaultSelectedClientId } from "@/demo/orders-board";
import { clientPartner, partners } from "@/demo/partners";
import { quoteStepByOrder, seedRefusalReasons } from "@/demo/price-test";
import { quotes, travelByCity } from "@/demo/quotes";
import { toolRecords } from "@/demo/stock";
import { teamMembers } from "@/demo/team";
import type { FinanceData } from "@/features/finance/data";
import type { GoalsData } from "@/features/goals/data";
import type { JobsData } from "@/features/jobs/data";
import type { OrdersData } from "@/features/orders/data";
import type { PartnersData } from "@/features/partners/data";
import type { QuoteSource } from "@/features/quote/data";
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
  people,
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
};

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
  orders: { load: async () => ordersData },
  jobs: { load: async () => jobsData },
  quotes: {
    ids: async () => orders.map((o) => o.number.replace("#", "")),
    load: async (id) => demoQuoteSource(id),
  },
  finance: { load: async () => financeData },
  goals: { load: async () => goalsData },
  team: { load: async () => teamData },
  partners: { load: async () => partnersData },
};
