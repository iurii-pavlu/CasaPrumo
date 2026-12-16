/**
 * The Orders KPI strip and the screen's clock (S-04, B-06c): leads this week,
 * conversion, average ticket and paid orders of the sprint, with the targets
 * of the Goals key results bound to those metrics. Loaded on the server (the
 * demo set or the database) and passed to the screen.
 */
import { company, funnel7d, leadsThisWeek } from "@/demo/company";
import { objectives } from "@/demo/goals";
import type { Funnel, Order } from "@/demo/types";

export interface OrdersKpi {
  /** The local moment, ISO with the São Paulo offset (a case answered now). */
  now: string;
  /** The local day (consent date, a paid override, follow-ups due). */
  today: string;
  /** First day of the current sprint: paid orders and the average ticket count from it. */
  sprintStart: string;
  /** Leads created since Monday, and the change against the same days of last week. */
  leadsThisWeek: { count: number; changeVsLastWeek: number };
  /** Funnel of the last 7 days (conversion: agreed of leads). */
  funnel7d: Funnel;
  /** Targets of the sprint's key results bound to these metrics; null when none is bound. */
  targets: { paidOrders: number | null; averageTicketCents: number | null; conversionPercent: number | null };
}

const kr = (id: string) => objectives.flatMap((o) => o.keyResults).find((k) => k.id === id);

/** The demo set's strip (Phase A figures). */
export const demoOrdersKpi: OrdersKpi = {
  now: company.now,
  today: company.today,
  sprintStart: company.sprint.startDate,
  leadsThisWeek,
  funnel7d,
  targets: {
    paidOrders: kr("kr1")?.target ?? null,
    averageTicketCents: kr("kr2")?.target ?? null,
    conversionPercent: kr("kr3")?.target ?? null,
  },
};

/** Orders paid since the sprint started. */
export function paidSince(orders: readonly Order[], sprintStart: string): Order[] {
  return orders.filter((o) => o.status === "paid" && (o.paidAt ?? "") >= sprintStart);
}

/** Average ticket of the orders paid since the sprint started, rounded to whole reais (in cents). */
export function averageTicketSince(orders: readonly Order[], sprintStart: string): number {
  const paid = paidSince(orders, sprintStart);
  if (paid.length === 0) return 0;
  const total = paid.reduce((sum, o) => sum + (o.amountCents ?? 0), 0);
  return Math.round(total / paid.length / 100) * 100;
}
