/**
 * Review request after payment (B-26, docs/BACKEND.md §4.4).
 *
 * - When an order turns paid, `queueOnPaid` (called by `onOrderPaid`, in the
 *   paying transaction) plans one request per order, due `delayMinutes` after
 *   the payment (setting `reviews.request`, default 120). It runs in a
 *   savepoint and never throws: a review request must never undo a payment.
 * - The job `review_request_dispatch` (every 15 min, `dispatchReviewRequests`)
 *   plans the requests a paying transaction could not, and prepares the
 *   message of each request that is due: the PT-BR text with the company's
 *   Google review link and its wa.me link (a `message_queue` row, the message
 *   log). Nothing is sent by the app.
 * - «Pedir avaliação» (`openReviewRequest`): the owner, a manager or the
 *   order's installer opens the chat in WhatsApp; the request counts as sent,
 *   at any time after the payment (the installer may ask on the spot).
 * - «Отзыв получен» (`markReviewReceived`): the owner or a manager records the
 *   review that came back and its stars; the order's review status and the
 *   reviews KR read it.
 *
 * Every write has its journal entry in the same transaction (invariant 7);
 * the client's name, phone and the message text stay out of the journal (the
 * message log keeps them).
 */
import { and, eq, gte, isNull, lte, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import {
  defaultReviewRules,
  firstNameOf,
  REVIEW_RULES_KEY,
  reviewRequestText,
  reviewRulesValue,
  type ReviewRules,
} from "@/features/reviews/review-request";
import { waMeLink } from "@/features/quote/message";
import { withAudit } from "@/server/audit";
import { rowScopeOf, setRowScope, systemScope } from "@/server/access/rows";
import type { AuditContext, AuditEventInput, AuditRecorder, DbExecutor } from "@/server/audit/types";
import { orderHasClient } from "@/server/clients/live";
import { recordOrderStep } from "@/server/metrics/events";
import { settingAt } from "@/server/quotes/rules";
import { localInstant, orderNumber } from "@/server/repositories/db/shared";

export type ReviewErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "NOT_PAID"
  | "NO_LINK"
  | "NOT_SENT"
  | "ALREADY_RECEIVED"
  | "CANCELLED"
  | "INVALID"
  | "UNCHANGED"
  | "SETTINGS_INVALID";

/** The review request cannot be handled as asked; nothing was written. */
export class ReviewError extends Error {
  readonly code: ReviewErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: ReviewErrorCode, message: string) {
    super(message);
    this.name = "ReviewError";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Orders paid this far back still get a request the paying transaction could not plan. */
export const CATCH_UP_DAYS = 7;
/** Requests prepared in one run at most; the next run takes the rest. */
const PREPARE_BATCH = 200;

/** dd.mm hh:mm, São Paulo. */
const shortLocal = (at: Date) => {
  const s = localInstant(at);
  return `${s.slice(8, 10)}.${s.slice(5, 7)} ${s.slice(11, 16)}`;
};

/** Fernanda Souza → «Fernanda S.», as Google shows a reviewer. */
export function maskReviewer(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  const last = parts.length > 1 ? ` ${parts.at(-1)!.charAt(0).toUpperCase()}.` : "";
  return `${parts[0]}${last}`;
}

/**
 * The rules in force at `at`: the setting, or the defaults when none is
 * stored. A stored value that does not parse stops the step (SETTINGS_INVALID)
 * rather than falling back quietly.
 */
export async function loadReviewRules(db: DbExecutor, at: Date): Promise<ReviewRules> {
  const value = await settingAt(db, REVIEW_RULES_KEY, at);
  if (value === undefined) return defaultReviewRules;
  const parsed = reviewRulesValue.safeParse(value);
  if (!parsed.success)
    throw new ReviewError("SETTINGS_INVALID", `Setting "${REVIEW_RULES_KEY}" is not valid`);
  return parsed.data;
}

// ── Planning ──────────────────────────────────────────────────────────────

/**
 * Plans the order's request, in the caller's transaction (the order row
 * locked, a row scope that writes review requests). Nothing for an order that
 * is not paid, whose review already came, or whose client was erased (LGPD).
 * Idempotent: one request per order.
 */
export async function queueReviewRequest(
  tx: DbExecutor,
  audit: AuditRecorder,
  orderId: string,
  now: Date,
): Promise<{ id: string; dueAt: Date } | null> {
  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      paidAt: schema.orders.paidAt,
      reviewStatus: schema.orders.reviewStatus,
    })
    .from(schema.orders)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .where(
      and(eq(schema.orders.id, orderId), isNull(schema.orders.deletedAt), isNull(schema.clients.deletedAt)),
    );
  if (!order || order.status !== "paid" || !order.paidAt || order.reviewStatus !== "not_yet") return null;
  const rules = await loadReviewRules(tx, now);
  const dueAt = new Date(order.paidAt.getTime() + rules.delayMinutes * 60_000);
  const [row] = await tx
    .insert(schema.reviewRequests)
    .values({ orderId: order.id, dueAt, status: "queued" })
    .onConflictDoNothing({ target: schema.reviewRequests.orderId })
    .returning({ id: schema.reviewRequests.id });
  if (!row) return null;
  audit.record({
    section: "orders",
    action: "create",
    entityType: "review_request",
    entityId: row.id,
    summaryRu: `Просьба об отзыве по заказу ${orderNumber(order.number)} запланирована на ${shortLocal(dueAt)}`,
    diff: { after: { orderId: order.id, dueAt: dueAt.toISOString(), status: "queued" } },
  });
  return { id: row.id, dueAt };
}

/**
 * The request step of an order that has just been paid, inside the paying
 * transaction. It runs in a savepoint and never throws: a request that cannot
 * be planned (a setting that does not parse) must not undo the payment, so
 * the error is logged and `review_request_dispatch` plans it later.
 */
export async function queueOnPaid(
  tx: DbExecutor,
  audit: AuditRecorder,
  orderId: string,
  now: Date,
): Promise<{ id: string; dueAt: Date } | null | "failed"> {
  // The journal entry is kept back until the savepoint holds, so a rolled-back step leaves none.
  const entries: AuditEventInput[] = [];
  const held: AuditRecorder = { record: (entry) => void entries.push(entry) };
  try {
    const queued = await tx.transaction((sp) => queueReviewRequest(sp, held, orderId, now));
    for (const entry of entries) audit.record(entry);
    return queued;
  } catch (error) {
    console.error(
      "[reviews] review request on payment failed, the dispatch job takes it:",
      errorLabel(error),
    );
    return "failed";
  }
}

function errorLabel(error: unknown): string {
  if (error instanceof ReviewError) return `${error.name} ${error.code}`;
  return error instanceof Error ? error.name : "unknown error";
}

/** Thrown inside `withAudit` when a step wrote nothing, so the empty transaction ends. */
class NothingWritten extends Error {}

export interface DispatchResult {
  /** Requests planned for paid orders that had none. */
  queued: number;
  /** Due requests whose message was prepared. */
  prepared: number;
  /** Due requests cancelled because the client was erased. */
  cancelled: number;
  /** Due requests waiting because no Google review link is set. */
  waitingForLink: number;
  failed: number;
}

/**
 * `review_request_dispatch`: plans the requests of orders paid in the last
 * `CATCH_UP_DAYS` that have none, then prepares the message of each due
 * request (`queued`, due, no message yet). Each order is its own transaction;
 * one that fails is logged and taken again by the next run.
 */
export async function dispatchReviewRequests(
  db: DbExecutor,
  context: AuditContext,
  now: Date = new Date(),
): Promise<DispatchResult> {
  const result: DispatchResult = { queued: 0, prepared: 0, cancelled: 0, waitingForLink: 0, failed: 0 };
  const since = new Date(now.getTime() - CATCH_UP_DAYS * 86_400_000);

  const missing = await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    return tx
      .select({ id: schema.orders.id })
      .from(schema.orders)
      .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
      .leftJoin(schema.reviewRequests, eq(schema.reviewRequests.orderId, schema.orders.id))
      .where(
        and(
          eq(schema.orders.status, "paid"),
          eq(schema.orders.reviewStatus, "not_yet"),
          gte(schema.orders.paidAt, since),
          isNull(schema.orders.deletedAt),
          isNull(schema.clients.deletedAt),
          isNull(schema.reviewRequests.id),
        ),
      );
  });
  for (const { id } of missing) {
    try {
      await withAudit(db, context, async (tx, audit) => {
        await setRowScope(tx, systemScope);
        await tx
          .select({ id: schema.orders.id })
          .from(schema.orders)
          .where(eq(schema.orders.id, id))
          .for("update");
        if (!(await queueReviewRequest(tx, audit, id, now))) throw new NothingWritten();
      });
      result.queued += 1;
    } catch (error) {
      if (error instanceof NothingWritten) continue;
      result.failed += 1;
      console.error(`[reviews] planning the request of order ${id} failed:`, errorLabel(error));
    }
  }

  const due = await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    return tx
      .select({ id: schema.reviewRequests.id, orderId: schema.reviewRequests.orderId })
      .from(schema.reviewRequests)
      .where(
        and(
          eq(schema.reviewRequests.status, "queued"),
          lte(schema.reviewRequests.dueAt, now),
          isNull(schema.reviewRequests.messageId),
        ),
      )
      .orderBy(schema.reviewRequests.dueAt)
      .limit(PREPARE_BATCH);
  });
  if (due.length === 0) return result;
  let rules: ReviewRules;
  try {
    rules = await db.transaction(async (tx) => {
      await setRowScope(tx, systemScope);
      return loadReviewRules(tx, now);
    });
  } catch (error) {
    result.failed += due.length;
    console.error("[reviews] review rules cannot be read:", errorLabel(error));
    return result;
  }

  for (const request of due) {
    try {
      const outcome = await withAudit(db, context, async (tx, audit) => {
        await setRowScope(tx, systemScope);
        return prepareDueRequest(tx, audit, request, rules, now);
      });
      result[outcome] += 1;
    } catch (error) {
      if (error instanceof NothingWritten) continue;
      if (error instanceof ReviewError && error.code === "NO_LINK") {
        result.waitingForLink += 1;
        continue;
      }
      result.failed += 1;
      console.error(`[reviews] preparing request ${request.id} failed:`, errorLabel(error));
    }
  }
  return result;
}

async function prepareDueRequest(
  tx: DbExecutor,
  audit: AuditRecorder,
  request: { id: string; orderId: string },
  rules: ReviewRules,
  now: Date,
): Promise<"prepared" | "cancelled"> {
  // The order first, then its request, as payments and «Pedir avaliação» lock them.
  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      clientId: schema.orders.clientId,
      clientName: schema.clients.name,
      phone: schema.clients.phoneE164,
      clientErased: schema.clients.deletedAt,
      orderDeleted: schema.orders.deletedAt,
    })
    .from(schema.orders)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .where(eq(schema.orders.id, request.orderId))
    .for("update", { of: schema.orders });
  const [current] = await tx
    .select({ status: schema.reviewRequests.status, messageId: schema.reviewRequests.messageId })
    .from(schema.reviewRequests)
    .where(eq(schema.reviewRequests.id, request.id))
    .for("update");
  // Opened or handled meanwhile on a phone: nothing to prepare.
  if (!order || !current || current.status !== "queued" || current.messageId) throw new NothingWritten();
  const label = orderNumber(order.number);
  // `orderHasClient` again: an erasure that held the order until now has just emptied the client.
  if (
    order.clientErased ||
    order.phone === null ||
    order.orderDeleted ||
    !(await orderHasClient(tx, order.id))
  ) {
    await tx
      .update(schema.reviewRequests)
      .set({ status: "cancelled", updatedAt: now })
      .where(eq(schema.reviewRequests.id, request.id));
    audit.record({
      section: "orders",
      action: "update",
      entityType: "review_request",
      entityId: request.id,
      summaryRu: `Просьба об отзыве по заказу ${label} отменена: клиент удалён или заказ удалён`,
      diff: { before: { status: "queued" }, after: { status: "cancelled" } },
    });
    return "cancelled";
  }
  if (!rules.googleReviewUrl) throw new ReviewError("NO_LINK", "No Google review link is set");

  const text = reviewRequestText(firstNameOf(order.clientName), rules.googleReviewUrl);
  const [message] = await tx
    .insert(schema.messageQueue)
    .values({
      clientId: order.clientId,
      orderId: order.id,
      kind: "service",
      renderedText: text,
      waLink: waMeLink(order.phone, text),
      status: "prepared",
      createdAt: now,
    })
    .returning({ id: schema.messageQueue.id });
  await tx
    .update(schema.reviewRequests)
    .set({ messageId: message.id, updatedAt: now })
    .where(eq(schema.reviewRequests.id, request.id));
  audit.record({
    section: "orders",
    action: "send_prepared",
    entityType: "review_request",
    entityId: request.id,
    summaryRu: `Просьба об отзыве по заказу ${label} готова, ждёт отправки в WhatsApp`,
    diff: { after: { messageId: message.id, status: "queued" } },
  });
  return "prepared";
}

// ── «Pedir avaliação» ─────────────────────────────────────────────────────

/** The order a request is opened for: by the job on the installer's phone, or by the order. */
export type ReviewTarget = { jobId: string } | { orderId: string };

interface Actor {
  id: string;
  role: string;
}

async function activeActor(tx: DbExecutor, actorId: string): Promise<Actor> {
  if (!UUID.test(actorId)) throw new ReviewError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active") throw new ReviewError("FORBIDDEN", "Unknown or inactive person");
  return { id: actorId, role: actor.role };
}

const isStaff = (role: string) => role === "owner" || role === "manager";

/**
 * The order of `target` that `actor` may ask a review for: the owner or a
 * manager any order, an installer only an order of their own job. Another
 * person's order answers NOT_FOUND, like an order that does not exist.
 */
async function targetOrderId(tx: DbExecutor, actor: Actor, target: ReviewTarget): Promise<string> {
  if ("jobId" in target) {
    if (!UUID.test(target.jobId)) throw new ReviewError("NOT_FOUND", "No such job");
    const [job] = await tx
      .select({ orderId: schema.jobs.orderId, installerId: schema.jobs.installerId })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.id, target.jobId), isNull(schema.jobs.deletedAt)));
    if (!job || (!isStaff(actor.role) && job.installerId !== actor.id))
      throw new ReviewError("NOT_FOUND", "No such job");
    return job.orderId;
  }
  if (!UUID.test(target.orderId)) throw new ReviewError("NOT_FOUND", "No such order");
  if (isStaff(actor.role)) return target.orderId;
  const [own] = await tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.orderId, target.orderId),
        eq(schema.jobs.installerId, actor.id),
        isNull(schema.jobs.deletedAt),
      ),
    )
    .limit(1);
  if (!own) throw new ReviewError("NOT_FOUND", "No such order");
  return target.orderId;
}

export interface OpenedReviewRequest {
  orderNumber: string;
  /** PT-BR text for the client. */
  text: string;
  /** https://wa.me/<number>?text=… */
  waLink: string;
  messageId: string;
  /** Opened before: the same chat again, only journalled. */
  repeated: boolean;
}

/**
 * «Pedir avaliação»: prepares the chat with the request and counts it as sent.
 * The owner, a manager or the order's installer (the server writes for the
 * installer, who has no write right on these tables). A request already sent
 * opens the same chat again (a second tap, another phone): only its journal entry is written.
 */
export async function openReviewRequest(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  target: ReviewTarget,
  now: Date = new Date(),
): Promise<OpenedReviewRequest> {
  const actor = await activeActor(tx, actorId);
  if (!isStaff(actor.role) && actor.role !== "installer")
    throw new ReviewError(
      "FORBIDDEN",
      "Only the owner, a manager or the order's installer asks for a review",
    );
  // An installer's own job is checked in code (`targetOrderId`: another person's job or order is
  // NOT_FOUND), because the reads and writes after it run as the server: the installer has no
  // right on these tables.
  await setRowScope(
    tx,
    isStaff(actor.role) ? rowScopeOf({ role: actor.role, personId: actorId }) : systemScope,
  );
  const orderId = await targetOrderId(tx, actor, target);

  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      reviewStatus: schema.orders.reviewStatus,
      clientId: schema.orders.clientId,
      clientName: schema.clients.name,
      phone: schema.clients.phoneE164,
    })
    .from(schema.orders)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    // An erased client (LGPD) keeps no name to greet and gets no message.
    .where(
      and(eq(schema.orders.id, orderId), isNull(schema.orders.deletedAt), isNull(schema.clients.deletedAt)),
    )
    .for("update", { of: schema.orders });
  // `orderHasClient` again: an erasure that held the order until now has just emptied the client.
  if (!order || order.phone === null || !(await orderHasClient(tx, order.id)))
    throw new ReviewError("NOT_FOUND", "No such order, or its client was erased");
  const label = orderNumber(order.number);
  if (order.status !== "paid")
    throw new ReviewError("NOT_PAID", `Order ${label} is not paid (${order.status})`);

  let [request] = await tx
    .select({
      id: schema.reviewRequests.id,
      status: schema.reviewRequests.status,
      messageId: schema.reviewRequests.messageId,
    })
    .from(schema.reviewRequests)
    .where(eq(schema.reviewRequests.orderId, order.id))
    .for("update");
  if (!request) {
    // Not planned yet (a payment whose planning failed, or a review that came by itself): plan it now.
    if (order.reviewStatus === "received")
      throw new ReviewError("ALREADY_RECEIVED", `Order ${label} already has its review`);
    const queued = await queueReviewRequest(tx, audit, order.id, now);
    if (!queued) throw new ReviewError("NOT_FOUND", "No such order");
    request = { id: queued.id, status: "queued", messageId: null };
  }
  if (request.status === "received")
    throw new ReviewError("ALREADY_RECEIVED", `Order ${label} already has its review`);
  if (request.status === "cancelled")
    throw new ReviewError("CANCELLED", `The review request of order ${label} was cancelled`);

  if (request.status === "sent" && request.messageId) {
    const [sent] = await tx
      .select({ text: schema.messageQueue.renderedText, waLink: schema.messageQueue.waLink })
      .from(schema.messageQueue)
      .where(eq(schema.messageQueue.id, request.messageId));
    if (sent) {
      // Opening the chat again is still a step someone took: journalled, nothing else written.
      audit.record({
        section: "orders",
        action: "send_prepared",
        entityType: "review_request",
        entityId: request.id,
        summaryRu: `Просьба об отзыве по заказу ${label} снова открыта в WhatsApp`,
        diff: { after: { status: "sent", messageId: request.messageId, repeated: true } },
      });
      return {
        orderNumber: label,
        text: sent.text,
        waLink: sent.waLink,
        messageId: request.messageId,
        repeated: true,
      };
    }
  }

  const rules = await loadReviewRules(tx, now);
  if (!rules.googleReviewUrl) throw new ReviewError("NO_LINK", "No Google review link is set");
  const text = reviewRequestText(firstNameOf(order.clientName), rules.googleReviewUrl);
  const waLink = waMeLink(order.phone, text);
  let messageId: string;
  if (request.messageId) {
    // Prepared by the dispatch job: the same row, with the link in force now.
    await tx
      .update(schema.messageQueue)
      .set({
        renderedText: text,
        waLink,
        status: "sent_marked",
        openedAt: now,
        sentMarkedAt: now,
        updatedAt: now,
      })
      .where(eq(schema.messageQueue.id, request.messageId));
    messageId = request.messageId;
  } else {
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
    messageId = message.id;
  }
  const wasStatus = request.status;
  await tx
    .update(schema.reviewRequests)
    .set({ status: "sent", sentAt: now, messageId, updatedAt: now })
    .where(eq(schema.reviewRequests.id, request.id));
  if (order.reviewStatus === "not_yet")
    await tx
      .update(schema.orders)
      .set({ reviewStatus: "sent", updatedAt: now })
      .where(eq(schema.orders.id, order.id));
  audit.record({
    section: "orders",
    action: "send_prepared",
    entityType: "review_request",
    entityId: request.id,
    summaryRu: `Просьба об отзыве по заказу ${label} открыта в WhatsApp`,
    diff: { before: { status: wasStatus }, after: { status: "sent", messageId } },
  });
  return { orderNumber: label, text, waLink, messageId, repeated: false };
}

// ── «Отзыв получен» ───────────────────────────────────────────────────────

export interface ReceivedReview {
  orderNumber: string;
  reviewId: string;
  rating: number;
}

/**
 * Records the review that came back for a request already sent: a `reviews`
 * row (Google, the stars, the client's first name and initial), the request
 * `received`, the order's review status `received`. The owner or a manager.
 */
export async function markReviewReceived(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  orderId: string,
  rating: number,
  now: Date = new Date(),
): Promise<ReceivedReview> {
  const actor = await activeActor(tx, actorId);
  if (!isStaff(actor.role))
    throw new ReviewError("FORBIDDEN", "Only the owner or a manager records a review");
  if (!Number.isInteger(rating) || rating < 1 || rating > 5)
    throw new ReviewError("INVALID", "A review has 1 to 5 stars");
  if (!UUID.test(orderId)) throw new ReviewError("NOT_FOUND", "No such order");
  await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actorId }));
  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      reviewStatus: schema.orders.reviewStatus,
      clientId: schema.orders.clientId,
      clientName: schema.clients.name,
    })
    .from(schema.orders)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .where(and(eq(schema.orders.id, orderId), isNull(schema.orders.deletedAt)))
    .for("update", { of: schema.orders });
  if (!order) throw new ReviewError("NOT_FOUND", "No such order");
  const label = orderNumber(order.number);
  if (order.status !== "paid")
    throw new ReviewError("NOT_PAID", `Order ${label} is not paid (${order.status})`);
  const [request] = await tx
    .select({ id: schema.reviewRequests.id, status: schema.reviewRequests.status })
    .from(schema.reviewRequests)
    .where(eq(schema.reviewRequests.orderId, order.id))
    .for("update");
  if (!request || request.status === "queued")
    throw new ReviewError("NOT_SENT", `The review request of order ${label} was not sent yet`);
  if (request.status === "received")
    throw new ReviewError("ALREADY_RECEIVED", `Order ${label} already has its review`);
  if (request.status === "cancelled")
    throw new ReviewError("CANCELLED", `The review request of order ${label} was cancelled`);

  // Read again under the order's lock: an erased client (LGPD) leaves the stars only.
  const hasClient = await orderHasClient(tx, order.id);
  const [review] = await tx
    .insert(schema.reviews)
    .values({
      platform: "google",
      orderId: order.id,
      clientId: order.clientId,
      rating,
      authorMasked: hasClient ? maskReviewer(order.clientName) || null : null,
      receivedAt: now,
    })
    .returning({ id: schema.reviews.id });
  await tx
    .update(schema.reviewRequests)
    .set({ status: "received", reviewReceivedAt: now, reviewId: review.id, rating, updatedAt: now })
    .where(eq(schema.reviewRequests.id, request.id));
  await tx
    .update(schema.orders)
    .set({ reviewStatus: "received", updatedAt: now })
    .where(eq(schema.orders.id, order.id));
  audit.record({
    section: "orders",
    action: "update",
    entityType: "review_request",
    entityId: request.id,
    summaryRu: `Отзыв по заказу ${label} получен: ${rating}★`,
    diff: { before: { status: request.status }, after: { status: "received", rating, reviewId: review.id } },
  });
  // A 5★ review is a funnel step (B-34).
  if (rating === 5) await recordOrderStep(tx, order.id, "review_5star", now);
  return { orderNumber: label, reviewId: review.id, rating };
}

// ── Settings ──────────────────────────────────────────────────────────────

/**
 * Saves the review rules in force from `at` as the next version of
 * `reviews.request`, inside the caller's `withAudit`. The active owner only;
 * refuses values outside the limits (a link that is not Google's) and a save
 * that changes nothing.
 */
export async function saveReviewRules(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  next: ReviewRules,
  at: Date = new Date(),
): Promise<ReviewRules> {
  const actor = await activeActor(tx, actorId);
  if (actor.role !== "owner")
    throw new ReviewError("FORBIDDEN", "Only the active owner edits the review request");
  // The database checks again that this transaction is the active owner's (migration 0034).
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
  const parsed = reviewRulesValue.safeParse({
    delayMinutes: next.delayMinutes,
    googleReviewUrl: next.googleReviewUrl.trim(),
  });
  if (!parsed.success) throw new ReviewError("INVALID", "A review request setting is outside its limits");
  // Two saves at once would take the same next version; one waits for the other.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:settings:reviews'))`);
  const before = await loadReviewRules(tx, at).catch(() => null);
  if (
    before &&
    before.delayMinutes === parsed.data.delayMinutes &&
    before.googleReviewUrl === parsed.data.googleReviewUrl
  )
    throw new ReviewError("UNCHANGED", "Nothing changed");
  const [row] = await tx
    .select({ max: sql<number>`coalesce(max(${schema.settings.version}), 0)::int` })
    .from(schema.settings)
    .where(eq(schema.settings.key, REVIEW_RULES_KEY));
  await tx.insert(schema.settings).values({
    key: REVIEW_RULES_KEY,
    value: parsed.data,
    version: (row?.max ?? 0) + 1,
    effectiveFrom: at,
    createdBy: actorId,
  });
  const changes: string[] = [];
  if (before?.delayMinutes !== parsed.data.delayMinutes)
    changes.push(`через ${before?.delayMinutes ?? "?"} → ${parsed.data.delayMinutes} мин после оплаты`);
  if (before?.googleReviewUrl !== parsed.data.googleReviewUrl)
    changes.push(
      parsed.data.googleReviewUrl === ""
        ? "ссылка на отзыв в Google убрана"
        : before?.googleReviewUrl
          ? "ссылка на отзыв в Google изменена"
          : "ссылка на отзыв в Google задана",
    );
  audit.record({
    section: "settings",
    action: "update",
    entityType: "setting",
    entityId: REVIEW_RULES_KEY,
    summaryRu: `Просьба об отзыве: ${changes.join("; ")}`,
    diff: { before, after: parsed.data },
  });
  return parsed.data;
}
