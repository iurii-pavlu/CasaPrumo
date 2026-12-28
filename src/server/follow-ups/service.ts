/**
 * Follow-ups of a sent quote (B-18, docs/BACKEND.md §4.3). They are planned
 * when the quote goes out (`planFollowUps`, called by `sendQuote`); the owner
 * or a manager then works the «К дожиму сегодня» queue:
 *
 * - «Открыть WhatsApp» (`openFollowUp`): the PT-BR /retorno or /ultimo text
 *   and its wa.me link are prepared (a `message_queue` row, the message log)
 *   and the follow-up counts as sent, as in Phase A. Nothing is sent by the
 *   app: the person sends it in WhatsApp.
 * - «Клиент ответил» (`markClientReplied`): every pending follow-up of the
 *   order is cancelled. The same happens by itself when the order leaves
 *   «Смета отправлена» on the board (`cancelPendingFollowUps`, called by
 *   `moveOrder`, B-14).
 *
 * Each call runs in the caller's `withAudit` with a journal entry for every
 * write (invariant 7); the person is checked again (an active owner or
 * manager) and works in their own row scope. The client's name, phone and the
 * message text stay out of the journal (the message log keeps them).
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import { followUpText, type FollowUpKind } from "@/demo/leads";
import { followUpDueAt } from "@/features/orders/follow-up-schedule";
import { waMeLink } from "@/features/quote/message";
import type { WorkCalendar } from "@/lib/working-time";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { loadWorkCalendar, WorkCalendarError } from "@/server/calendar";
import { localInstant, orderNumber } from "@/server/repositories/db/shared";

export type FollowUpErrorCode =
  "FORBIDDEN" | "NOT_FOUND" | "NOT_PENDING" | "NOT_WAITING" | "NONE_PENDING" | "SETTINGS_INVALID";

/** The follow-up cannot be handled as asked; nothing was written. */
export class FollowUpError extends Error {
  readonly code: FollowUpErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: FollowUpErrorCode, message: string) {
    super(message);
    this.name = "FollowUpError";
    this.code = code;
  }
}

export const KIND_RU: Record<FollowUpKind, string> = { retorno_24h: "+24 ч", ultimo_72h: "+72 ч" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** dd.mm hh:mm, São Paulo. */
const shortLocal = (at: Date) => {
  const s = localInstant(at);
  return `${s.slice(8, 10)}.${s.slice(5, 7)} ${s.slice(11, 16)}`;
};

/** The work calendar of the order's city in force at `at` (its municipal holidays count there). */
async function calendarOfOrder(db: DbExecutor, orderId: string, at: Date): Promise<WorkCalendar> {
  const [order] = await db
    .select({ city: schema.cities.slug })
    .from(schema.orders)
    .innerJoin(schema.cities, eq(schema.cities.id, schema.orders.cityId))
    .where(eq(schema.orders.id, orderId));
  try {
    return await loadWorkCalendar(db, order?.city ?? null, at);
  } catch (error) {
    if (error instanceof WorkCalendarError) throw new FollowUpError("SETTINGS_INVALID", error.message);
    throw error;
  }
}

/**
 * Plans the +24 h and +72 h follow-ups of a quote just sent, inside the
 * working hours and never on a closed day of the order's city (C-02), in the
 * sender's open transaction (the order row locked). A
 * follow-up already planned for the quote stays as it is (unique per quote and
 * kind); pending follow-ups of the order's earlier quotes are cancelled, so the
 * client is reminded of the newest quote only, once.
 */
export async function planFollowUps(
  tx: DbExecutor,
  audit: AuditRecorder,
  quote: { id: string; orderId: string; orderNumber: number },
  sentAt: Date,
): Promise<{ kind: FollowUpKind; dueAt: Date }[]> {
  const calendar = await calendarOfOrder(tx, quote.orderId, sentAt);
  await cancelPendingFollowUps(
    tx,
    audit,
    { id: quote.orderId, number: quote.orderNumber },
    "отправлена новая смета",
    sentAt,
    quote.id,
  );
  const kinds: FollowUpKind[] = ["retorno_24h", "ultimo_72h"];
  const planned = await tx
    .insert(schema.followUps)
    .values(kinds.map((kind) => ({ quoteId: quote.id, kind, dueAt: followUpDueAt(sentAt, kind, calendar) })))
    .onConflictDoNothing({ target: [schema.followUps.quoteId, schema.followUps.kind] })
    .returning({ id: schema.followUps.id, kind: schema.followUps.kind, dueAt: schema.followUps.dueAt });
  const label = orderNumber(quote.orderNumber);
  for (const row of planned)
    audit.record({
      section: "orders",
      action: "create",
      entityType: "follow_up",
      entityId: row.id,
      summaryRu: `Напоминание ${KIND_RU[row.kind]} по смете заказа ${label}: ${shortLocal(row.dueAt)}`,
      diff: {
        after: { quoteId: quote.id, kind: row.kind, dueAt: row.dueAt.toISOString(), status: "pending" },
      },
    });
  return planned.map(({ kind, dueAt }) => ({ kind, dueAt }));
}

/** The active owner or manager, with their row scope set on `tx`. */
async function assertFollowUpWorker(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new FollowUpError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new FollowUpError("FORBIDDEN", "Only an active owner or manager works follow-ups");
  await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));
}

export interface OpenedFollowUp {
  orderNumber: string;
  kind: FollowUpKind;
  /** PT-BR text for the client. */
  text: string;
  /** https://wa.me/<number>?text=… */
  waLink: string;
  messageId: string;
}

/** «Открыть WhatsApp» on a follow-up: prepares the chat and marks the follow-up sent. */
export async function openFollowUp(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  followUpId: string,
  now: Date = new Date(),
): Promise<OpenedFollowUp> {
  await assertFollowUpWorker(tx, actorId);
  if (!UUID.test(followUpId)) throw new FollowUpError("NOT_FOUND", "No such follow-up");
  // The order first, then its follow-up, as a send and a move lock them.
  const [found] = await tx
    .select({ orderId: schema.quotes.orderId })
    .from(schema.followUps)
    .innerJoin(schema.quotes, eq(schema.quotes.id, schema.followUps.quoteId))
    .where(eq(schema.followUps.id, followUpId));
  if (!found) throw new FollowUpError("NOT_FOUND", "No such follow-up");
  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      clientId: schema.orders.clientId,
      clientName: schema.clients.name,
      phone: schema.clients.phoneE164,
    })
    .from(schema.orders)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    // An erased client (LGPD) keeps no name to greet and gets no message.
    .where(
      and(
        eq(schema.orders.id, found.orderId),
        isNull(schema.orders.deletedAt),
        isNull(schema.clients.deletedAt),
      ),
    )
    .for("update", { of: schema.orders });
  if (!order || order.phone === null) throw new FollowUpError("NOT_FOUND", "No such follow-up");
  const [followUp] = await tx
    .select({ id: schema.followUps.id, kind: schema.followUps.kind, status: schema.followUps.status })
    .from(schema.followUps)
    .where(eq(schema.followUps.id, followUpId))
    .for("update");
  const label = orderNumber(order.number);
  if (followUp.status !== "pending")
    throw new FollowUpError("NOT_PENDING", `The follow-up of order ${label} is ${followUp.status}`);
  if (order.status !== "quote_sent")
    throw new FollowUpError("NOT_WAITING", `Order ${label} no longer waits for an answer (${order.status})`);

  const firstName = order.clientName.trim().split(/\s+/)[0] ?? order.clientName;
  const text = followUpText(followUp.kind, firstName);
  const waLink = waMeLink(order.phone, text);
  const [message] = await tx
    .insert(schema.messageQueue)
    .values({
      clientId: order.clientId,
      orderId: order.id,
      kind: "service",
      renderedText: text,
      waLink,
      status: "sent_marked",
      openedAt: now,
      sentMarkedAt: now,
      createdBy: actorId,
      createdAt: now,
    })
    .returning({ id: schema.messageQueue.id });
  await tx
    .update(schema.followUps)
    .set({ status: "sent_marked", sentMarkedAt: now, messageId: message.id, updatedAt: now })
    .where(eq(schema.followUps.id, followUp.id));
  audit.record({
    section: "orders",
    action: "send_prepared",
    entityType: "follow_up",
    entityId: followUp.id,
    summaryRu: `Напоминание ${KIND_RU[followUp.kind]} по смете заказа ${label} открыто в WhatsApp`,
    diff: {
      before: { status: "pending" },
      after: { status: "sent_marked", messageId: message.id },
    },
  });
  return { orderNumber: label, kind: followUp.kind, text, waLink, messageId: message.id };
}

/**
 * Cancels every pending follow-up of the order in the caller's transaction
 * (the order row already locked by the caller) and journals it once.
 * Returns how many were cancelled.
 */
export async function cancelPendingFollowUps(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  reasonRu: string,
  now: Date,
  /** A quote whose follow-ups stay (the one just sent). */
  keepQuoteId?: string,
): Promise<number> {
  const quoteIds = (
    await tx.select({ id: schema.quotes.id }).from(schema.quotes).where(eq(schema.quotes.orderId, order.id))
  )
    .map((q) => q.id)
    .filter((id) => id !== keepQuoteId);
  if (quoteIds.length === 0) return 0;
  const cancelled = await tx
    .update(schema.followUps)
    .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
    .where(and(inArray(schema.followUps.quoteId, quoteIds), eq(schema.followUps.status, "pending")))
    .returning({ id: schema.followUps.id, kind: schema.followUps.kind });
  if (cancelled.length > 0)
    audit.record({
      section: "orders",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: `Напоминания по заказу ${orderNumber(order.number)} отменены (${cancelled.length}): ${reasonRu}`,
      diff: { after: { cancelledFollowUps: cancelled.map((c) => ({ id: c.id, kind: c.kind })) } },
    });
  return cancelled.length;
}

/** «Клиент ответил»: the order's pending follow-ups are cancelled. */
export async function markClientReplied(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  orderLabel: string,
  now: Date = new Date(),
): Promise<{ orderNumber: string; cancelled: number }> {
  await assertFollowUpWorker(tx, actorId);
  const m = /^#?(\d{1,7})$/.exec(orderLabel.trim());
  const [order] = !m
    ? []
    : await tx
        .select({ id: schema.orders.id, number: schema.orders.number })
        .from(schema.orders)
        .where(and(eq(schema.orders.number, Number(m[1])), isNull(schema.orders.deletedAt)))
        .for("update");
  if (!order) throw new FollowUpError("NOT_FOUND", "No such order");
  const cancelled = await cancelPendingFollowUps(tx, audit, order, "клиент ответил", now);
  if (cancelled === 0)
    throw new FollowUpError("NONE_PENDING", `Order ${orderNumber(order.number)} has no pending follow-up`);
  return { orderNumber: orderNumber(order.number), cancelled };
}
