/**
 * Money given back to a client (S1, the owner's rules of 22/12/2026, design
 * `docs/plans/s1-refunds.md`), recorded and cancelled by the owner:
 *
 * - `recordRefund`: a refund of a confirmed payment, typed by the owner: cash,
 *   card, transfer, or an ordinary Pix sent from the bank app (a devolução made
 *   in the bank app is never typed: the bank's record books it, S1d). It
 *   writes a `payment_refunds` row decided at once, and a minus line in the
 *   books (income, below 0, on the São Paulo day the money went back). The
 *   order's action (rule 2) comes with it:
 *   - `none`: nothing to decide on an order: a Pix on no order sent back, or
 *     money above the order's amount given back (a paid order, or an advance
 *     above the amount);
 *   - `await_payment`: the order waits for the refunded money again: a paid
 *     order goes back to `awaiting_payment` / `partially_paid`, loses
 *     `paid_at` and its unpaid shares (`unpayOrder`); an order still waiting
 *     has its active Pix QR withdrawn at the bank (it shows the old amount);
 *     an advance (`job_scheduled`) stays as it is and Finish asks for the
 *     whole amount;
 *   - `reduce_amount` and `close_order` come with S1b-2b (`NOT_YET`). Until
 *     then an order whose advance was all given back can be moved to
 *     «Потерян» from «Работа запланирована», which closes its waiting refunds
 *     (`src/server/orders/moves.ts`); an order that went back to «Ждёт
 *     оплату» can't be (the board refuses it, `MONEY_OWED`) and waits for
 *     `close_order` in S1b-2b.
 * - `cancelRefund`: rule 4, a refund typed by mistake: the row keeps its
 *   figures and gets `reversed_*`, its minus line leaves the books, and the
 *   order's money is computed again. An order that now has its amount again
 *   turns paid (`onOrderPaid` accrues afresh); an order still waiting has its
 *   active QR withdrawn. A refund with `none` changes no order.
 *
 * Both run inside the caller's `withAudit`, only for the active owner, then as
 * the server (`system`). Locks: a Pix's EndToEndId (the booking's lock), the
 * order `FOR UPDATE`, the payment, then the refund rows, as `reversePayment`.
 * An order marked paid by hand (now or before its money was complete) waits
 * for S1b-2b (`OVERRIDE_ORDER`), as for a cancelled payment.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { assertOwner, LedgerError } from "@/server/finance/ledger";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import { bookBankRefunds } from "./bank-refunds";
import { closeActiveCharge, ManualPaymentError } from "./manual";
import { onOrderPaid, type OrderPaidResult } from "./order-paid";
import { receivedOf } from "./received";
import type { PixProvider } from "./types";
import { hadOverride, unpayOrder, type UnpaidOrder } from "./unpay";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const REFUND_REASON_MIN = 5;
export const REFUND_REASON_MAX = 300;
/** The most one refund takes: the payment's own ceiling. */
const MAX_REFUND_CENTS = 100_000_000;

export type RefundErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID"
  | "STALE"
  | "NOT_REFUNDABLE"
  | "TOO_MUCH"
  | "ACTION"
  | "NOT_YET"
  | "OVERRIDE_ORDER"
  | "NOT_CANCELLABLE"
  | "PIX_PAID"
  | "PIX_UNAVAILABLE";

/** The refund cannot be written as asked; nothing was written. */
export class RefundError extends Error {
  readonly code: RefundErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: RefundErrorCode, message: string) {
    super(message);
    this.name = "RefundError";
    this.code = code;
  }
}

export const REFUND_METHODS = ["cash", "card", "transfer", "pix"] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];
export type RefundAction = "await_payment" | "reduce_amount" | "close_order" | "none";

const REFUND_METHOD_RU: Record<RefundMethod, string> = {
  cash: "наличные",
  card: "карта",
  transfer: "перевод",
  pix: "Pix из банка",
};

export interface RefundRequest {
  paymentId: string;
  amountCents: number;
  method: RefundMethod;
  /** São Paulo day the money went back, `YYYY-MM-DD`: not before the payment's day, not after today. */
  refundedOn: string;
  reason: string;
  orderAction: RefundAction;
  /** What the screen showed the payment still holds (its amount less its live refunds). */
  expectedRefundableCents: number;
}

export interface RecordedRefund {
  refundId: string;
  orderNumber: string | null;
  orderStatus: string | null;
  receivedCents: number | null;
  dueCents: number | null;
  closedChargeTxid: string | null;
  unpaid: UnpaidOrder | null;
}

export interface CancelRefundRequest {
  refundId: string;
  reason: string;
  /** The refund's amount the screen showed. */
  expectedAmountCents: number;
}

/**
 * The bank's refunds of the payment that waited as a clash, read again from the bank when the
 * typed refund was cancelled (S1d-2); null when none waited.
 */
export interface ClashReread {
  /** The bank answered with the Pix. */
  bankAnswered: boolean;
  /** Bank refunds booked now. */
  booked: number;
  bookedCents: number;
  /** Clashes still waiting: they still do not fit, or the bank did not answer («банк не ответил, попробуем снова»). */
  stillWaiting: number;
}

export interface CancelledRefund {
  refundId: string;
  orderNumber: string | null;
  orderStatus: string | null;
  receivedCents: number | null;
  dueCents: number | null;
  closedChargeTxid: string | null;
  paid: OrderPaidResult | null;
  clash: ClashReread | null;
}

/** Orders whose payments take a refund: those that take money, and paid ones. */
const REFUNDABLE = ["job_scheduled", "awaiting_payment", "partially_paid", "paid"] as const;
type Refundable = (typeof REFUNDABLE)[number];

const STATUS_RU: Record<Refundable, string> = {
  job_scheduled: "монтаж запланирован",
  awaiting_payment: "ждёт оплату",
  partially_paid: "оплачен частично",
  paid: "оплачен",
};

const normalize = (reason: string) => reason.replace(/\s+/g, " ").trim();

/** The refund's instant: now for today, else midday of that São Paulo day. */
/** A real calendar day written YYYY-MM-DD (2026-02-31 is not one). */
const isRealDay = (day: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const at = new Date(`${day}T12:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
};

const refundedAtOf = (date: string, now: Date) =>
  date === localDate(now) ? now : new Date(`${date}T12:00:00-03:00`);

async function ownerThenServer(tx: DbExecutor, actorId: string): Promise<void> {
  try {
    await assertOwner(tx, actorId);
  } catch (error) {
    if (error instanceof LedgerError) throw new RefundError("FORBIDDEN", error.message);
    throw error;
  }
  // The person is checked; the writes (refunds, books, payouts, commissions) are the server's.
  await setRowScope(tx, systemScope);
}

const orderColumns = {
  id: schema.orders.id,
  number: schema.orders.number,
  cityId: schema.orders.cityId,
  status: schema.orders.status,
  finalAmountCents: schema.orders.finalAmountCents,
  paidAt: schema.orders.paidAt,
  paidOverrideBy: schema.orders.paidOverrideBy,
};
type LockedOrder = { [K in keyof typeof orderColumns]: (typeof schema.orders.$inferSelect)[K] };

/** The EndToEndId lock of a Pix, then its order `FOR UPDATE`, then the payment. */
async function lockPayment(tx: DbExecutor, paymentId: string) {
  const [found] = await tx
    .select({ orderId: schema.payments.orderId, e2eId: schema.payments.e2eId })
    .from(schema.payments)
    .where(eq(schema.payments.id, paymentId));
  if (!found) throw new RefundError("NOT_FOUND", "No such payment");
  if (found.e2eId)
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pix:${found.e2eId}`}, 0))`);
  const [order] = found.orderId
    ? await tx
        .select(orderColumns)
        .from(schema.orders)
        .where(eq(schema.orders.id, found.orderId))
        .for("update")
    : [];
  const [payment] = await tx
    .select()
    .from(schema.payments)
    .where(eq(schema.payments.id, paymentId))
    .for("update");
  // Moved to or from an order between the two reads: the screen is out of date.
  if (!payment || payment.orderId !== (order?.id ?? null))
    throw new RefundError("STALE", `Payment ${paymentId} changed since the page was loaded`);
  return { order: (order ?? null) as LockedOrder | null, payment };
}

async function liveRefundedOf(tx: DbExecutor, paymentId: string): Promise<number> {
  const [row] = await tx
    .select({ cents: sql<string>`coalesce(sum(${schema.paymentRefunds.amountCents}), 0)::text` })
    .from(schema.paymentRefunds)
    .where(and(eq(schema.paymentRefunds.paymentId, paymentId), isNull(schema.paymentRefunds.reversedAt)));
  return Number(row?.cents ?? 0);
}

/** Withdraws the order's active QR; the bank's two refusals become the refund's. */
async function withdrawQr(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  order: LockedOrder,
  now: Date,
  whyRu: string,
): Promise<string | null> {
  try {
    return await closeActiveCharge(tx, audit, provider, order, now, whyRu);
  } catch (error) {
    if (
      error instanceof ManualPaymentError &&
      (error.code === "PIX_PAID" || error.code === "PIX_UNAVAILABLE")
    )
      throw new RefundError(error.code, error.message);
    throw error;
  }
}

/** The order's state from its received money: an advance stays scheduled, else what is owed. */
function stateOf(status: Refundable, receivedCents: number, finalCents: number): Refundable {
  if (status === "job_scheduled") return "job_scheduled";
  if (receivedCents >= finalCents) return "paid";
  return receivedCents > 0 ? "partially_paid" : "awaiting_payment";
}

export async function recordRefund(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  actorId: string,
  request: RefundRequest,
  now: Date = new Date(),
): Promise<RecordedRefund> {
  await ownerThenServer(tx, actorId);
  if (!UUID.test(request.paymentId)) throw new RefundError("NOT_FOUND", "No such payment");
  const reason = normalize(request.reason);
  if (reason.length < REFUND_REASON_MIN || reason.length > REFUND_REASON_MAX)
    throw new RefundError("INVALID", `The reason takes ${REFUND_REASON_MIN}–${REFUND_REASON_MAX} characters`);
  const cents = request.amountCents;
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_REFUND_CENTS)
    throw new RefundError("INVALID", "The amount is above R$ 0,00 and at most the payment");
  if (!(REFUND_METHODS as readonly string[]).includes(request.method))
    throw new RefundError("INVALID", "Unknown refund method");
  if (!isRealDay(request.refundedOn) || request.refundedOn > localDate(now))
    throw new RefundError("INVALID", "The day is a São Paulo day not after today");
  if (request.orderAction === "reduce_amount" || request.orderAction === "close_order")
    throw new RefundError("NOT_YET", `The order action ${request.orderAction} comes with S1b-2b`);

  const { order, payment } = await lockPayment(tx, request.paymentId);
  if (payment.status !== "confirmed")
    throw new RefundError("NOT_REFUNDABLE", "Only a confirmed payment is refunded");
  if (request.refundedOn < localDate(payment.paidAt))
    throw new RefundError("INVALID", "Money goes back on or after the day it came");
  const refundable = Number(payment.amountCents) - (await liveRefundedOf(tx, payment.id));
  if (refundable !== request.expectedRefundableCents)
    throw new RefundError(
      "STALE",
      `Payment ${payment.id} holds ${refundable}, not ${request.expectedRefundableCents}`,
    );
  if (cents > refundable) throw new RefundError("TOO_MUCH", `Payment ${payment.id} holds ${refundable}`);

  const label = order ? orderNumber(order.number) : null;
  let status: Refundable | null = null;
  let receivedAfter: number | null = null;
  if (order) {
    if (!(REFUNDABLE as readonly string[]).includes(order.status) || order.finalAmountCents === null)
      throw new RefundError("NOT_REFUNDABLE", `Order ${label} is ${order.status}`);
    if (order.paidOverrideBy || (await hadOverride(tx, order.id)))
      throw new RefundError(
        "OVERRIDE_ORDER",
        `Order ${label} was marked paid by hand; its refunds come with S1b-2b`,
      );
    status = order.status as Refundable;
    receivedAfter = (await receivedOf(tx, order.id)).receivedCents - cents;
    // `none` only where nothing changes: an order that still holds its amount after the refund
    // (money above it given back; a paid order, or an advance above the amount). Everything else
    // waits for the money again. An order still waiting for its money never gets here.
    const overpayment = receivedAfter >= order.finalAmountCents;
    if (request.orderAction === "none" ? !overpayment : overpayment)
      throw new RefundError(
        "ACTION",
        overpayment
          ? `Order ${label} still holds its amount: the refund needs no decision (none)`
          : `Order ${label} needs a decision: the refunded money is due again`,
      );
  } else if (request.orderAction !== "none")
    throw new RefundError("ACTION", "A Pix on no order needs no decision (none)");

  const how = REFUND_METHOD_RU[request.method];
  const whyRu = `клиенту возвращено ${formatMoney(cents)} (${reason})`;
  let closedChargeTxid: string | null = null;
  if (order && (status === "awaiting_payment" || status === "partially_paid"))
    closedChargeTxid = await withdrawQr(
      tx,
      audit,
      provider,
      order,
      now,
      "сумма к оплате изменилась: возврат клиенту",
    );

  const refundedAt = refundedAtOf(request.refundedOn, now);
  const [refund] = await tx
    .insert(schema.paymentRefunds)
    .values({
      paymentId: payment.id,
      orderId: order?.id ?? null,
      amountCents: cents,
      refundedAt,
      source: "owner",
      method: request.method,
      orderAction: request.orderAction,
      decidedBy: actorId,
      decidedAt: now,
      reason,
      recordedBy: actorId,
    })
    .returning({ id: schema.paymentRefunds.id });
  audit.record({
    section: "finance",
    action: "create",
    entityType: "payment_refund",
    entityId: refund.id,
    summaryRu: `Возврат клиенту ${order ? `по заказу ${label}` : "по Pix без заказа"}: ${how} ${formatMoney(cents)} из ${formatMoney(Number(payment.amountCents))}, записал владелец. ${request.orderAction === "await_payment" ? "Заказ снова ждёт эти деньги" : "Решение по заказу не нужно"}. Причина: ${reason}`,
    diff: {
      after: {
        paymentId: payment.id,
        orderId: order?.id ?? null,
        amountCents: cents,
        method: request.method,
        refundedOn: request.refundedOn,
        orderAction: request.orderAction,
        reason,
        refundableBeforeCents: refundable,
      },
    },
  });

  // The books' minus line: income below 0 on the day the money went back, in the category of
  // the payment's own income row.
  const [paymentLine] = await tx
    .select({ category: schema.ledgerEntries.category, cityId: schema.ledgerEntries.cityId })
    .from(schema.ledgerEntries)
    .where(and(eq(schema.ledgerEntries.paymentId, payment.id), isNull(schema.ledgerEntries.deletedAt)));
  const description = order
    ? `Возврат клиенту · заказ ${label} · ${how}`
    : `Возврат клиенту · Pix без заказа · ${how}`;
  const minus = {
    type: "income" as const,
    category: paymentLine?.category ?? ("services" as const),
    amountCents: -cents,
    date: request.refundedOn,
    method: request.method,
    description,
    orderId: order?.id ?? null,
    refundId: refund.id,
    cityId: order?.cityId ?? paymentLine?.cityId ?? null,
  };
  const [entry] = await tx
    .insert(schema.ledgerEntries)
    .values(minus)
    .returning({ id: schema.ledgerEntries.id });
  audit.record({
    section: "finance",
    action: "create",
    entityType: "ledger_entry",
    entityId: entry.id,
    summaryRu: `Доход −${formatMoney(cents)}: ${description}`,
    diff: { after: minus },
  });

  if (!order || status === null || receivedAfter === null)
    return {
      refundId: refund.id,
      orderNumber: null,
      orderStatus: null,
      receivedCents: null,
      dueCents: null,
      closedChargeTxid,
      unpaid: null,
    };

  const finalCents = order.finalAmountCents!;
  const next = request.orderAction === "none" ? status : stateOf(status, receivedAfter, finalCents);
  let unpaid: UnpaidOrder | null = null;
  if (next !== status) {
    await tx
      .update(schema.orders)
      .set({ status: next, paidAt: next === "paid" ? order.paidAt : null, updatedAt: now })
      .where(eq(schema.orders.id, order.id));
    audit.record({
      section: "orders",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: `Заказ ${label}: ${STATUS_RU[status]} → ${STATUS_RU[next]}, получено ${formatMoney(receivedAfter)} из ${formatMoney(finalCents)} (${whyRu})`,
      diff: {
        before: { status, paidAt: order.paidAt?.toISOString() ?? null },
        after: { status: next, paidAt: null, receivedCents: receivedAfter, finalAmountCents: finalCents },
      },
    });
    if (status === "paid") unpaid = await unpayOrder(tx, audit, order, payment.id, whyRu, now);
  }
  return {
    refundId: refund.id,
    orderNumber: label,
    orderStatus: next,
    receivedCents: receivedAfter,
    dueCents: finalCents - receivedAfter,
    closedChargeTxid,
    unpaid,
  };
}

export async function cancelRefund(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  actorId: string,
  request: CancelRefundRequest,
  now: Date = new Date(),
): Promise<CancelledRefund> {
  await ownerThenServer(tx, actorId);
  if (!UUID.test(request.refundId)) throw new RefundError("NOT_FOUND", "No such refund");
  const reason = normalize(request.reason);
  if (reason.length < REFUND_REASON_MIN || reason.length > REFUND_REASON_MAX)
    throw new RefundError("INVALID", `The reason takes ${REFUND_REASON_MIN}–${REFUND_REASON_MAX} characters`);

  const [found] = await tx
    .select({ paymentId: schema.paymentRefunds.paymentId })
    .from(schema.paymentRefunds)
    .where(eq(schema.paymentRefunds.id, request.refundId));
  if (!found) throw new RefundError("NOT_FOUND", "No such refund");
  const { order, payment } = await lockPayment(tx, found.paymentId);
  const [refund] = await tx
    .select()
    .from(schema.paymentRefunds)
    .where(eq(schema.paymentRefunds.id, request.refundId))
    .for("update");
  const cents = Number(refund.amountCents);
  if (refund.reversedAt || cents !== request.expectedAmountCents || refund.orderId !== (order?.id ?? null))
    throw new RefundError("STALE", `Refund ${refund.id} changed since the page was loaded`);
  // The bank's record is never cancelled here; an order closed with its refund is reopened first.
  if (refund.source !== "owner")
    throw new RefundError("NOT_CANCELLABLE", "A refund from the bank's record is the bank's");
  if (refund.orderAction === "close_order" || refund.orderAction === "reduce_amount")
    throw new RefundError(
      "NOT_CANCELLABLE",
      `A refund decided as ${refund.orderAction} is undone with S1b-2b`,
    );
  const label = order ? orderNumber(order.number) : null;
  if (order && (order.paidOverrideBy || (await hadOverride(tx, order.id))))
    throw new RefundError(
      "OVERRIDE_ORDER",
      `Order ${label} was marked paid by hand; its refunds come with S1b-2b`,
    );

  const status = order ? (order.status as Refundable) : null;
  if (order && !(REFUNDABLE as readonly string[]).includes(order.status))
    throw new RefundError("NOT_REFUNDABLE", `Order ${label} is ${order.status}`);
  let closedChargeTxid: string | null = null;
  if (order && (status === "awaiting_payment" || status === "partially_paid"))
    closedChargeTxid = await withdrawQr(
      tx,
      audit,
      provider,
      order,
      now,
      "сумма к оплате изменилась: возврат клиенту отменён",
    );

  await tx
    .update(schema.paymentRefunds)
    .set({ reversedAt: now, reversedBy: actorId, reversalReason: reason })
    .where(eq(schema.paymentRefunds.id, refund.id));
  audit.record({
    section: "finance",
    action: "update",
    entityType: "payment_refund",
    entityId: refund.id,
    summaryRu: `Возврат ${formatMoney(cents)} ${order ? `по заказу ${label}` : "по Pix без заказа"} отменён как ошибочный: ${reason}`,
    diff: {
      before: { reversedAt: null },
      after: { reversedAt: now.toISOString(), reason, paymentId: payment.id, amountCents: cents },
    },
  });
  const [entry] = await tx
    .select()
    .from(schema.ledgerEntries)
    .where(and(eq(schema.ledgerEntries.refundId, refund.id), isNull(schema.ledgerEntries.deletedAt)))
    .for("update");
  if (entry) {
    await tx
      .update(schema.ledgerEntries)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(schema.ledgerEntries.id, entry.id));
    audit.record({
      section: "finance",
      action: "delete",
      entityType: "ledger_entry",
      entityId: entry.id,
      summaryRu: `Доход −${formatMoney(cents)} убран из книги: возврат отменён как ошибочный`,
      diff: {
        before: {
          type: entry.type,
          category: entry.category,
          amountCents: Number(entry.amountCents),
          date: entry.date,
          refundId: refund.id,
        },
        after: { deletedAt: now.toISOString(), reason },
      },
    });
  }

  const clash = await rereadClashes(tx, audit, provider, payment, order ?? null, label, now);
  if (!order || status === null)
    return {
      refundId: refund.id,
      orderNumber: null,
      orderStatus: null,
      receivedCents: null,
      dueCents: null,
      closedChargeTxid,
      paid: null,
      clash,
    };
  const money = await receivedOf(tx, order.id);
  const finalCents = order.finalAmountCents!;
  const next = stateOf(status, money.receivedCents, finalCents);
  let paid: OrderPaidResult | null = null;
  if (next !== status) {
    const paidAt = next === "paid" ? (money.lastPaidAt ?? now) : null;
    await tx
      .update(schema.orders)
      .set({ status: next, paidAt, updatedAt: now })
      .where(eq(schema.orders.id, order.id));
    audit.record({
      section: "orders",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: `Заказ ${label}: ${STATUS_RU[status]} → ${STATUS_RU[next]}, получено ${formatMoney(money.receivedCents)} из ${formatMoney(finalCents)} (возврат ${formatMoney(cents)} отменён${
        clash && clash.bookedCents > 0
          ? `, вместо него записан возврат банка ${formatMoney(clash.bookedCents)}`
          : ""
      })`,
      diff: {
        before: { status },
        after: {
          status: next,
          paidAt: paidAt?.toISOString() ?? null,
          receivedCents: money.receivedCents,
          finalAmountCents: finalCents,
        },
      },
    });
    if (next === "paid") paid = await onOrderPaid(tx, audit, order.id, now);
    // The bank's refund booked in its place took more than the typed one gave back.
    else if (status === "paid")
      await unpayOrder(
        tx,
        audit,
        order,
        payment.id,
        "банк вернул клиенту больше, чем отменённый возврат",
        now,
      );
  }
  return {
    refundId: refund.id,
    orderNumber: label,
    orderStatus: next,
    receivedCents: money.receivedCents,
    dueCents: finalCents - money.receivedCents,
    closedChargeTxid,
    paid,
    clash,
  };
}

/**
 * When a bank refund of this payment waits as a clash (S1d-1), the Pix is read again from the
 * bank by its EndToEndId, in this request, and what fits now is booked (`bookBankRefunds`, the
 * EndToEndId lock is held by `lockPayment`). If the bank does not answer, the clash stays and the
 * reconcile job reads it again; the cancellation goes on either way.
 */
async function rereadClashes(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  payment: typeof schema.payments.$inferSelect,
  order: LockedOrder | null,
  label: string | null,
  now: Date,
): Promise<ClashReread | null> {
  if (!payment.e2eId) return null;
  const [waiting] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.paymentRefundClashes)
    .where(
      and(
        eq(schema.paymentRefundClashes.paymentId, payment.id),
        isNull(schema.paymentRefundClashes.resolvedAt),
      ),
    );
  const open = waiting?.n ?? 0;
  if (open === 0) return null;
  let pix = null;
  try {
    pix = await provider.getReceivedPix(payment.e2eId);
  } catch (error) {
    console.error("[pix] refund clash: the bank did not answer:", (error as Error).name);
  }
  if (!pix || pix.e2eId !== payment.e2eId) {
    audit.record({
      section: "finance",
      action: "refund_reported",
      entityType: "payment",
      entityId: payment.id,
      summaryRu: `Возврат банка по Pix ${label ? `заказа ${label}` : "без заказа"} не перечитан: банк не ответил, попробуем снова при сверке`,
      diff: { after: { clash: true, reread: "no_answer", waiting: open } },
    });
    return { bankAnswered: false, booked: 0, bookedCents: 0, stillWaiting: open };
  }
  const result = await bookBankRefunds(
    tx,
    audit,
    pix,
    {
      id: payment.id,
      amountCents: Number(payment.amountCents),
      paidAt: payment.paidAt,
      orderId: payment.orderId,
    },
    order,
    now,
  );
  return {
    bankAnswered: true,
    booked: result.booked.length,
    bookedCents: result.booked.reduce((sum, b) => sum + b.amountCents, 0),
    stillWaiting: open - result.resolved,
  };
}
