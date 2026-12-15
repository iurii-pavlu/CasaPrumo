/**
 * Derived numbers that several screens show. Screens read these instead of
 * hard-coding figures, so the prototype stays consistent (A-04).
 */
import { company, financeWeek } from "./company";
import { objectives } from "./goals";
import { orders } from "./orders";
import { orderStatuses, type Order, type OrderStatus } from "./types";

export function ordersByStatus(status: OrderStatus): Order[] {
  return orders.filter((o) => o.status === status);
}

export function pipelineCounts(): Record<OrderStatus, number> {
  return Object.fromEntries(orderStatuses.map((s) => [s, ordersByStatus(s).length])) as Record<
    OrderStatus,
    number
  >;
}

/** Orders paid since the sprint started; `list` is the board (demo by default, the database from B-06a). */
export function paidOrdersInSprint(list: readonly Order[] = orders): Order[] {
  return list.filter((o) => o.status === "paid" && (o.paidAt ?? "") >= company.sprint.startDate);
}

/** Average ticket of paid sprint orders, rounded to whole reais (in cents). */
export function averageTicketCents(list: readonly Order[] = orders): number {
  const paid = paidOrdersInSprint(list);
  if (paid.length === 0) return 0;
  const total = paid.reduce((sum, o) => sum + (o.amountCents ?? 0), 0);
  return Math.round(total / paid.length / 100) * 100;
}

export function weekProfitCents(): number {
  return financeWeek.revenueCents - financeWeek.costsCents;
}

/** Average OKR score across objectives, two decimals. */
export function averageOkrScore(): number {
  const sum = objectives.reduce((s, o) => s + o.score, 0);
  return Math.round((sum / objectives.length) * 100) / 100;
}
