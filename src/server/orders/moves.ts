/**
 * Pipeline moves on the server (B-14, docs/BACKEND.md §4.12): the owner or a
 * manager moves an order between the board's columns (Orders → Воронка, drag
 * on a computer or «Перевести в» in the client panel). The form's rules are
 * shared with the screen in `src/features/orders/move-form.ts`.
 *
 * One transaction, inside the caller's `withAudit`; a journal entry for every
 * write (invariant 7). The person is checked again (an active owner or
 * manager); the writes then run as the server (`system` row scope), because a
 * paid mark writes payouts and margins, which only the server writes.
 *
 * - The order row is locked first (`FOR UPDATE`), like Finish, the Pix booking
 *   and the owner's payment (B-21a, B-24, B-27c), so they never deadlock.
 * - The screen sends the column it showed the order in; another column now
 *   (a Finish, a Pix, another device) is refused as `STALE`.
 * - A paid order stays paid (`NOT_ALLOWED`): taking money back is a refund,
 *   not a move. An order whose job is under way (started, not finished)
 *   does not move (`JOB_IN_PROGRESS`).
 * - An order that waits for its money (`awaiting_payment`, `partially_paid`,
 *   shown under «Монтаж в графике») only leaves by being paid
 *   (`MONEY_OWED`): its Pix QR and the money already received belong to it.
 * - An order that leaves «Смета отправлена» has the pending follow-ups of its
 *   quotes cancelled (B-18): the client answered.
 * - «Потерян» needs a refusal reason, and is refused while the order holds a
 *   confirmed payment (`HAS_PAYMENTS`: an advance is refunded first). Moving a
 *   lost order back clears the reason.
 * - «Сдано и оплачено» is the owner's alone (`OWNER_ONLY`) and needs the
 *   order's amount (`NO_AMOUNT`). Confirmed payments that cover the amount
 *   make it a plain paid order. Otherwise it is the owner's override of
 *   invariant 2: a reason of 3–300 characters (`OVERRIDE_REQUIRED` without
 *   one), `paid_override_by` / `paid_override_reason` on the order, an active
 *   Pix QR withdrawn at the bank first (`PIX_PAID` / `PIX_UNAVAILABLE` as for
 *   the owner's payment, nothing written), and the journal names the amounts.
 *   No payment or ledger row is invented: money that later arrives is booked
 *   as usual. Either way `onOrderPaid` (payout accrual, margin snapshot) runs
 *   in the same transaction, as the server, like every other way an order
 *   turns paid.
 */
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { RefusalReason } from "@/demo/orders-board";
import type { OrderStatus } from "@/demo/types";
import { parseMove, type MoveDraft, type MoveErrors } from "@/features/orders/move-form";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { orderHasClient } from "@/server/clients/live";
import { cancelPendingFollowUps } from "@/server/follow-ups/service";
import { closeActiveCharge, ManualPaymentError } from "@/server/payments/manual";
import { onOrderPaid, type OrderPaidResult } from "@/server/payments/order-paid";
import { receivedOf } from "@/server/payments/received";
import { recordOrderStep } from "@/server/metrics/events";
import type { PixProvider } from "@/server/payments/types";
import { boardStatus } from "@/server/repositories/db/orders";
import { orderNumber } from "@/server/repositories/db/shared";

export type MoveErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID"
  | "STALE"
  | "NOT_ALLOWED"
  | "OWNER_ONLY"
  | "NO_AMOUNT"
  | "HAS_PAYMENTS"
  | "JOB_IN_PROGRESS"
  | "MONEY_OWED"
  | "OVERRIDE_REQUIRED"
  | "PIX_PAID"
  | "PIX_UNAVAILABLE"
  | "REFUND_DECISION";

/** The move cannot be made as asked; nothing was written. */
export class MoveError extends Error {
  readonly code: MoveErrorCode;
  readonly errors: MoveErrors;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: MoveErrorCode, message: string, errors: MoveErrors = {}) {
    super(message);
    this.name = "MoveError";
    this.code = code;
    this.errors = errors;
  }
}

export interface MoveRequest {
  /** «#0142». */
  orderNumber: string;
  draft: MoveDraft;
}

export interface MovedOrder {
  orderNumber: string;
  /** The board column the order is in now. */
  status: OrderStatus;
  /** The order's own state in the database. */
  dbStatus: (typeof schema.orderStatus.enumValues)[number];
  /** Set when the owner marked it paid without payments covering it. */
  overridden: boolean;
  paidAt: Date | null;
  /** The active Pix QR withdrawn by a manual paid mark, if there was one. */
  closedChargeTxid: string | null;
  paid: OrderPaidResult | null;
}

export const STATUS_RU: Record<OrderStatus, string> = {
  new_lead: "Новая заявка",
  quote_sent: "Смета отправлена",
  visit_scheduled: "Выезд назначен",
  job_scheduled: "Монтаж в графике",
  paid: "Сдано и оплачено",
  lost: "Потерян",
};

export const REFUSAL_RU: Record<RefusalReason, string> = {
  too_expensive: "дорого",
  chose_another: "выбрал другого",
  postponed: "отложил",
  timing: "не подошли сроки",
  not_our_profile: "не наш профиль",
  no_reply: "нет ответа",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Waiting for money after the job: leaves only by being paid. */
const OWED: ReadonlySet<string> = new Set(["awaiting_payment", "partially_paid"]);

/** «#0142» → 142, or null. */
function orderNumberOf(label: string): number | null {
  const m = /^#?(\d{1,7})$/.exec(label.trim());
  return m ? Number(m[1]) : null;
}

/** Moves the order inside the caller's `withAudit` transaction. */
export async function moveOrder(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  actorId: string,
  request: MoveRequest,
  now: Date = new Date(),
): Promise<MovedOrder> {
  if (!UUID.test(actorId)) throw new MoveError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new MoveError("FORBIDDEN", "Only an active owner or manager moves orders");

  const parsed = parseMove(request.draft);
  if (!parsed.ok) throw new MoveError("INVALID", "The move does not parse", parsed.errors);
  const { from, to, refusalReason, overrideReason } = parsed.value;
  if (to === "paid" && actor.role !== "owner")
    throw new MoveError("OWNER_ONLY", "Only the owner marks an order paid on the board");

  // The person is checked; the rest runs as the server, because a paid mark writes payouts
  // and margins, which only the server writes (the payment check itself would also work in
  // the owner's or manager's scope: both read every payment).
  await setRowScope(tx, systemScope);

  const number = orderNumberOf(request.orderNumber);
  const [order] =
    number === null
      ? []
      : await tx
          .select({
            id: schema.orders.id,
            number: schema.orders.number,
            status: schema.orders.status,
            finalAmountCents: schema.orders.finalAmountCents,
            lostReason: schema.orders.lostReason,
          })
          .from(schema.orders)
          .where(and(eq(schema.orders.number, number), isNull(schema.orders.deletedAt)))
          .for("update");
  // A lost order of an erased client (LGPD) stays closed: there is nobody to serve any more. One
  // that a restored backup shows open (C-30b) may only be closed.
  const closing = (to === "paid" || to === "lost") && order?.status !== "lost";
  if (!order || (!closing && !(await orderHasClient(tx, order.id))))
    throw new MoveError("NOT_FOUND", "No such order, or its client was erased");
  const label = orderNumber(order.number);
  const shown = boardStatus(order.status);
  if (shown !== from) throw new MoveError("STALE", `Order ${label} is in ${shown} now, not ${from}`);
  if (to === from) throw new MoveError("INVALID", "The order is already in that column");
  if (order.status === "paid") throw new MoveError("NOT_ALLOWED", `Order ${label} is paid`);
  if (OWED.has(order.status) && to !== "paid")
    throw new MoveError("MONEY_OWED", `Order ${label} waits for its money (${order.status})`);

  const [running] = await tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.orderId, order.id),
        isNotNull(schema.jobs.startedAt),
        isNull(schema.jobs.finishedAt),
      ),
    )
    .limit(1);
  if (running) throw new MoveError("JOB_IN_PROGRESS", `Order ${label} has a job under way`);

  // Received money (confirmed payments less their refunds, S1): an advance refunded in full no
  // longer stops a move to lost.
  const received = await receivedOf(tx, order.id);
  const sums = { lastAt: received.lastPaidAt };
  const confirmed = received.receivedCents;

  if (to === "paid")
    return markPaid(tx, audit, provider, actorId, order, confirmed, sums.lastAt, overrideReason, now);

  if (to === "lost" && confirmed > 0)
    throw new MoveError("HAS_PAYMENTS", `Order ${label} holds ${confirmed} centavos of received money`);
  // S1, rule 2: money given back whose order still waits for it (or a bank refund not decided
  // yet) is closed with the order: closing it is the owner's decision for that refund.
  if (to === "lost") await closeOrderRefunds(tx, audit, actor.role, actorId, order, refusalReason, now);

  const lostReason = to === "lost" ? refusalReason : null;
  await tx
    .update(schema.orders)
    .set({ status: to, lostReason, updatedAt: now })
    .where(eq(schema.orders.id, order.id));
  // The client's answer moves the order on: its quote's reminders are no longer due (B-18).
  if (order.status === "quote_sent")
    await cancelPendingFollowUps(tx, audit, order, `заказ перенесён в «${STATUS_RU[to]}»`, now);
  // Funnel steps (B-34): a card moved to «Смета отправлена» is a quote sent (perhaps outside the
  // app); the client agreed when a sent quote's order goes to a visit, or any order to a job.
  if (to === "quote_sent") await recordOrderStep(tx, order.id, "quote_sent", now);
  if (to === "job_scheduled" || (to === "visit_scheduled" && order.status === "quote_sent"))
    await recordOrderStep(tx, order.id, "quote_accepted", now);
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu:
      to === "lost" && lostReason
        ? `Заказ ${label} потерян: ${REFUSAL_RU[lostReason]}`
        : `Заказ ${label}: ${STATUS_RU[from]} → ${STATUS_RU[to]}`,
    diff: {
      before: { status: order.status, lostReason: order.lostReason },
      after: { status: to, lostReason },
    },
  });
  return {
    orderNumber: label,
    status: to,
    dbStatus: to,
    overridden: false,
    paidAt: null,
    closedChargeTxid: null,
    paid: null,
  };
}

/**
 * Before an order with refunded money goes to lost: each of its live refunds that waits for the
 * money again (`await_payment`) or is not decided yet (a bank refund) gets `close_order`, by the
 * owner, with the refusal as its reason when it has none. A manager cannot take that decision
 * (`REFUND_DECISION`): the owner decides refunds.
 */
export async function closeOrderRefunds(
  tx: DbExecutor,
  audit: AuditRecorder,
  role: string,
  actorId: string,
  order: { id: string; number: number },
  refusalReason: string | null,
  now: Date,
): Promise<void> {
  const open = await tx
    .select({
      id: schema.paymentRefunds.id,
      amountCents: schema.paymentRefunds.amountCents,
      orderAction: schema.paymentRefunds.orderAction,
      reason: schema.paymentRefunds.reason,
    })
    .from(schema.paymentRefunds)
    .where(
      and(
        eq(schema.paymentRefunds.orderId, order.id),
        isNull(schema.paymentRefunds.reversedAt),
        or(isNull(schema.paymentRefunds.orderAction), eq(schema.paymentRefunds.orderAction, "await_payment")),
      ),
    )
    .for("update");
  if (open.length === 0) return;
  const label = orderNumber(order.number);
  if (role !== "owner")
    throw new MoveError("REFUND_DECISION", `Order ${label} has refunds only the owner decides on`);
  const why = `Заказ закрыт как потерянный: ${refusalReason ? REFUSAL_RU[refusalReason as keyof typeof REFUSAL_RU] : "без причины"}`;
  for (const refund of open) {
    const reason = refund.reason ?? why;
    await tx
      .update(schema.paymentRefunds)
      .set({ orderAction: "close_order", decidedBy: actorId, decidedAt: now, reason })
      .where(eq(schema.paymentRefunds.id, refund.id));
    audit.record({
      section: "finance",
      action: "update",
      entityType: "payment_refund",
      entityId: refund.id,
      summaryRu: `Возврат ${formatMoney(Number(refund.amountCents))} по заказу ${label}: заказ закрыт (${why})`,
      diff: {
        before: { orderAction: refund.orderAction },
        after: { orderAction: "close_order", decidedBy: actorId, reason },
      },
    });
  }
}

async function markPaid(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  actorId: string,
  order: { id: string; number: number; status: string; finalAmountCents: number | null },
  confirmed: number,
  lastPaidAt: Date | null,
  overrideReason: string | null,
  now: Date,
): Promise<MovedOrder> {
  const label = orderNumber(order.number);
  if (order.finalAmountCents === null)
    throw new MoveError("NO_AMOUNT", `Order ${label} has no agreed amount yet`);
  const total = order.finalAmountCents;
  const covered = confirmed >= total;
  if (!covered && overrideReason === null)
    throw new MoveError("OVERRIDE_REQUIRED", `Order ${label}: confirmed ${confirmed} of ${total} centavos`);

  let closedChargeTxid: string | null = null;
  if (!covered && OWED.has(order.status)) {
    try {
      closedChargeTxid = await closeActiveCharge(
        tx,
        audit,
        provider,
        order,
        now,
        "владелец отметил заказ оплаченным вручную",
      );
    } catch (error) {
      if (
        error instanceof ManualPaymentError &&
        (error.code === "PIX_PAID" || error.code === "PIX_UNAVAILABLE")
      )
        throw new MoveError(error.code, error.message);
      throw error;
    }
  }

  const paidAt = covered ? (lastPaidAt ?? now) : now;
  const override = covered ? null : overrideReason;
  await tx
    .update(schema.orders)
    .set({
      status: "paid",
      paidAt,
      lostReason: null,
      paidOverrideBy: override === null ? null : actorId,
      paidOverrideReason: override,
      updatedAt: now,
    })
    .where(eq(schema.orders.id, order.id));
  if (order.status === "quote_sent")
    await cancelPendingFollowUps(tx, audit, order, "заказ отмечен оплаченным", now);
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu: covered
      ? `Заказ ${label} оплачен: подтверждено ${formatMoney(confirmed)} из ${formatMoney(total)}`
      : `Владелец отметил заказ ${label} оплаченным вручную: подтверждено ${formatMoney(confirmed)} из ${formatMoney(total)}. Причина: ${override}`,
    diff: {
      before: { status: order.status },
      after: {
        status: "paid",
        paidAt: paidAt.toISOString(),
        confirmedCents: confirmed,
        finalAmountCents: total,
        paidOverride: override !== null,
        ...(override !== null && { paidOverrideReason: override }),
        closedChargeTxid,
      },
    },
  });

  const paid = await onOrderPaid(tx, audit, order.id, now);
  return {
    orderNumber: label,
    status: "paid",
    dbStatus: "paid",
    overridden: override !== null,
    paidAt,
    closedChargeTxid,
    paid,
  };
}
