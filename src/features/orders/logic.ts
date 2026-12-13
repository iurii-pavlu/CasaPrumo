/**
 * Pure rules of the Orders pipeline (S-04), kept apart from the UI so they can
 * be unit-tested and reused by the Phase B repository layer.
 */
import type { RefusalReason } from "@/demo/orders-board";
import type { Client, Order, OrderStatus } from "@/demo/types";

export interface BoardOrder extends Order {
  refusalReason?: RefusalReason;
  /** Set when the owner marked the order paid without a matching payment (invariant 2). */
  paidOverride?: boolean;
}

/** What a move needs before it can happen. */
export type MoveStep = "none" | "move" | "refusalReason" | "paidOverride";

/**
 * Moving to "lost" asks for the refusal reason; moving to "paid" without a
 * confirmed payment needs the owner's audited override (docs/BACKEND.md §3,
 * invariant 2). The demo has no payments for open orders, so every move into
 * "paid" goes through the override.
 */
export function moveStep(from: OrderStatus, to: OrderStatus): MoveStep {
  if (from === to) return "none";
  if (to === "lost") return "refusalReason";
  if (to === "paid") return "paidOverride";
  return "move";
}

export function applyMove(
  orders: readonly BoardOrder[],
  number: string,
  to: OrderStatus,
  extra: Partial<Pick<BoardOrder, "refusalReason" | "paidOverride" | "paidAt">> = {},
): BoardOrder[] {
  return orders.map((o) => {
    if (o.number !== number) return o;
    const next: BoardOrder = { ...o, status: to, ...extra };
    if (!extra.refusalReason) delete next.refusalReason;
    if (!extra.paidOverride) delete next.paidOverride;
    return next;
  });
}

/** Case- and accent-insensitive search over client name, job, order number and phone digits. */
export function matchesQuery(order: Order, client: Client | undefined, query: string, extra = ""): boolean {
  const q = normalise(query.trim());
  if (!q) return true;
  const haystack = normalise(
    [
      order.number,
      client?.firstName ?? "",
      order.title.ru,
      order.title["pt-BR"],
      client?.phoneMasked.replace(/\D/g, "") ?? "",
      extra,
    ].join(" "),
  );
  return haystack.includes(q);
}

/** Search over a client alone (Clients tab): name, district and phone digits. */
export function matchesClientQuery(client: Client, query: string): boolean {
  const q = normalise(query.trim());
  if (!q) return true;
  return normalise(
    [client.firstName, client.district ?? "", client.phoneMasked.replace(/\D/g, "")].join(" "),
  ).includes(q);
}

function normalise(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/** The paid column shows the latest card only, the rest behind "ещё N заказов" (mockup). */
export function collapsedPaid<T extends Pick<Order, "paidAt">>(
  paid: readonly T[],
  expanded: boolean,
): { shown: T[]; hidden: number } {
  const sorted = [...paid].sort((a, b) => (b.paidAt ?? "9999").localeCompare(a.paidAt ?? "9999"));
  if (expanded || sorted.length <= 1) return { shown: sorted, hidden: 0 };
  return { shown: sorted.slice(0, 1), hidden: sorted.length - 1 };
}

/** Round share in percent, or null without data. */
export function percent(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.round((numerator / denominator) * 100) : null;
}

/** Quote calculator of an order (S-10, docs/03_screens.md §3): "#0142" → "/orders/quote/0142". */
export function quoteHref(orderNumber: string): string {
  return `/orders/quote/${orderNumber.replace(/^#/, "")}`;
}
