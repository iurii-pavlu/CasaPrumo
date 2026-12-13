/**
 * Pure rules of the "К дожиму сегодня" queue (S-08, docs/BACKEND.md §4.3).
 * A follow-up is due today when its time is on or before the end of today
 * (overdue ones stay in the queue). It only counts while its order still
 * waits for an answer ("Смета отправлена").
 */
import type { FollowUp } from "@/demo/leads";
import type { Order } from "@/demo/types";

/** São Paulo calendar date of an ISO instant with offset. */
function localDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(iso));
}

function awaitingAnswer(orders: readonly Pick<Order, "number" | "status">[]) {
  return new Set(orders.filter((o) => o.status === "quote_sent").map((o) => o.number));
}

export interface FollowUpQueue {
  /** Due today or earlier: pending first, then the ones handled today. */
  today: FollowUp[];
  /** Pending later this week. */
  upcoming: FollowUp[];
  /** Pending items in `today`. */
  pendingToday: number;
}

export function followUpQueue(
  items: readonly FollowUp[],
  orders: readonly Pick<Order, "number" | "status">[],
  today: string,
  handledToday: ReadonlySet<string> = new Set(),
): FollowUpQueue {
  const open = awaitingAnswer(orders);
  const byDue = (a: FollowUp, b: FollowUp) => a.dueAt.localeCompare(b.dueAt);
  const due = items.filter((f) => localDate(f.dueAt) <= today);
  const pending = due.filter((f) => f.status === "pending" && open.has(f.orderNumber)).sort(byDue);
  const handled = due.filter((f) => handledToday.has(f.id) && f.status !== "pending").sort(byDue);
  const upcoming = items
    .filter((f) => f.status === "pending" && open.has(f.orderNumber) && localDate(f.dueAt) > today)
    .sort(byDue);
  return { today: [...pending, ...handled], upcoming, pendingToday: pending.length };
}

/** "Открыть WhatsApp": the owner opened the prepared message, so it counts as sent. */
export function markSent(items: readonly FollowUp[], id: string): FollowUp[] {
  return items.map((f) => (f.id === id && f.status === "pending" ? { ...f, status: "sent_marked" } : f));
}

/** "Клиент ответил": the client answered, so every pending follow-up of that order is cancelled. */
export function markReplied(items: readonly FollowUp[], orderNumber: string): FollowUp[] {
  return items.map((f) =>
    f.orderNumber === orderNumber && f.status === "pending" ? { ...f, status: "cancelled" } : f,
  );
}
