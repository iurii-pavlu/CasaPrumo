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
 *   - `reduce_amount` (S1b-2b): a discount or a compensation: the order's
 *     amount goes down by the refund, never below the money it still holds
 *     and never to zero; its state follows its money (an order left with
 *     nothing received waits for payment; an advance stays scheduled); a
 *     paid order's installer accruals and partner commission follow the new
 *     figures (an automatic correction naming the refund, refused when the
 *     partner's total for the order would go below zero,
 *     `PARTNER_BELOW_ZERO`) and its margin is taken again;
 *   - `close_order` (S1b-2b): only once all the order's money is back: the
 *     order is lost with the reason the owner picked, from any state that
 *     still holds money (a partly paid order too, which the board refuses),
 *     and its other refunds that waited for the money are closed with it.
 *     An order that already waits for all its money (`awaiting_payment`,
 *     after an earlier `await_payment`) has nothing left to refund here:
 *     changing that earlier decision is `decideRefund` (S1b-2c).
 *   Both are refused while any of the order's pay or commission is already
 *   paid out (`PAID_SHARES`): that becomes an overpayment the owner decides
 *   on, with S1c. A Pix on no order sent back in full settles its inbox row.
 * - `decideRefund` (S1b-2c): the owner's later decision on a refund whose
 *   order still waits for the money: «ждать доплату» becomes «уменьшить
 *   сумму» or «закрыть заказ», and a bank refund not decided yet (S1d) gets
 *   one of the three; every other decision is final.
 * - `cancelRefund`: rule 4, a refund typed by mistake: the row keeps its
 *   figures and gets `reversed_*`, its minus line leaves the books, and the
 *   order's money is computed again. An order that now has its amount again
 *   turns paid (`onOrderPaid` accrues afresh); an order still waiting has its
 *   active QR withdrawn. A refund with `none` changes no order. A refund that
 *   reduced or closed the order changed it and is not cancelled here
 *   (`NOT_CANCELLABLE`); a stray Pix's inbox row opens again.
 *
 * Both run inside the caller's `withAudit`, only for the active owner, then as
 * the server (`system`). Locks: a Pix's EndToEndId (the booking's lock), the
 * order `FOR UPDATE`, the payment, then the refund rows, as `reversePayment`.
 * An order marked paid by hand (now or before its money was complete) waits
 * for S1b-2b (`OVERRIDE_ORDER`), as for a cancelled payment.
 */
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { refusalReasons, type RefusalReason } from "@/demo/orders-board";
import { formatMoney } from "@/lib/format";
import { shareOfShare } from "@/lib/margin-engine";
import { percentOf } from "@/lib/money";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { assertOwner, LedgerError } from "@/server/finance/ledger";
import { snapshotOnClose } from "@/server/margin/snapshot";
import { payModelTerms } from "@/server/margin/inputs";
import { closeOrderRefunds, REFUSAL_RU } from "@/server/orders/moves";
import { releaseWithholdings } from "@/server/payouts/withholdings";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import { applyBankRefunds, bookBankRefunds, refundsRu, typedLeft } from "./bank-refunds";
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
  | "OVERRIDE_ORDER"
  | "NOT_CANCELLABLE"
  | "PAID_SHARES"
  | "JOB_IN_PROGRESS"
  | "PARTNER_BELOW_ZERO"
  | "NOT_DECIDABLE"
  | "PIX_PAID"
  | "PIX_UNAVAILABLE"
  | "NOT_MATCHABLE";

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
const ACTIONS = ["await_payment", "reduce_amount", "close_order", "none"] as const;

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
  /** With `close_order`: why the order is lost, as on the board's «Потерян». */
  lostReason?: RefusalReason;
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
  /** The last bank refund booked now (named on the order's unpaid line and its overpayments). */
  lastRefundId: string | null;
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

export interface DecideRefundRequest {
  refundId: string;
  /** The new decision: from «ждать доплату» to lower or close; an undecided bank refund also to wait. */
  orderAction: "await_payment" | "reduce_amount" | "close_order";
  /** With `close_order`: why the order is lost, as on the board's «Потерян». */
  lostReason?: RefusalReason;
  reason: string;
  /** The decision the screen showed: `await_payment`, or null for a bank refund still undecided. */
  expectedOrderAction: "await_payment" | null;
}

export interface DecidedRefund {
  refundId: string;
  orderNumber: string;
  orderStatus: string;
  receivedCents: number;
  dueCents: number;
  closedChargeTxid: string | null;
  paid: OrderPaidResult | null;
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

const ACTION_RU: Record<RefundAction, string> = {
  await_payment: "Заказ снова ждёт эти деньги",
  reduce_amount: "Сумма заказа уменьшена на эти деньги",
  close_order: "Заказ закрыт как потерянный",
  none: "Решение по заказу не нужно",
};

const normalize = (reason: string) => reason.replace(/\s+/g, " ").trim();

/** A real calendar day written YYYY-MM-DD (2026-02-31 is not one). */
const isRealDay = (day: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const at = new Date(`${day}T12:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
};

/** The refund's instant: now for today, else midday of that São Paulo day. */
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

/** «Уменьшить сумму»: the amount less the refund, never below the money the order still holds. */
function reducedFinal(finalCents: number, refundCents: number, receivedAfter: number): number {
  return Math.max(finalCents - refundCents, receivedAfter);
}

/** The order's state from its received money: an advance stays scheduled, else what is owed. */
function stateOf(status: Refundable, receivedCents: number, finalCents: number): Refundable {
  if (status === "job_scheduled") return "job_scheduled";
  if (receivedCents >= finalCents) return "paid";
  return receivedCents > 0 ? "partially_paid" : "awaiting_payment";
}

/**
 * The inbox row of a Pix on no order that went back to the client in full: nothing left to match.
 * Exported for S1d (a devolução the bank reports for a stray Pix). `actorId` is who settled it:
 * `unmatched_payments_resolved` asks for a person whenever the row is resolved, so a call by the
 * server needs that check widened first (S1d's migration).
 */
export async function settleInbox(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  paymentId: string,
  reason: string,
  now: Date,
): Promise<void> {
  const note = `возвращён клиенту целиком: ${reason}`;
  const [row] = await tx
    .update(schema.unmatchedPayments)
    .set({ resolvedBy: actorId, resolvedAt: now, resolutionNote: note, updatedAt: now })
    .where(
      and(eq(schema.unmatchedPayments.paymentId, paymentId), isNull(schema.unmatchedPayments.resolvedAt)),
    )
    .returning({ id: schema.unmatchedPayments.id });
  if (!row) return;
  audit.record({
    section: "finance",
    action: "update",
    entityType: "unmatched_payment",
    entityId: row.id,
    summaryRu: `Pix без заказа ${note}`,
    diff: { before: { resolvedAt: null }, after: { resolvedAt: now.toISOString(), resolutionNote: note } },
  });
}

/** A stray Pix whose refund was cancelled holds money again: its inbox row opens again. */
async function reopenInbox(
  tx: DbExecutor,
  audit: AuditRecorder,
  paymentId: string,
  reason: string,
): Promise<void> {
  const [before] = await tx
    .select()
    .from(schema.unmatchedPayments)
    .where(eq(schema.unmatchedPayments.paymentId, paymentId))
    .for("update");
  if (!before?.resolvedAt) return;
  await tx
    .update(schema.unmatchedPayments)
    .set({ resolvedBy: null, resolvedAt: null, resolutionNote: null, updatedAt: new Date() })
    .where(eq(schema.unmatchedPayments.id, before.id));
  audit.record({
    section: "finance",
    action: "update",
    entityType: "unmatched_payment",
    entityId: before.id,
    summaryRu: `Pix без заказа снова ждёт привязки: возврат отменён (${reason})`,
    diff: {
      before: {
        resolvedBy: before.resolvedBy,
        resolvedAt: before.resolvedAt.toISOString(),
        resolutionNote: before.resolutionNote,
      },
      after: { resolvedAt: null },
    },
  });
}

/** Pay in a payout that is no longer due, or a partner commission already paid out. */
async function hasPaidShares(tx: DbExecutor, orderId: string): Promise<boolean> {
  const [row] = await tx
    .execute<{ n: string }>(
      sql`select
      (select count(*) from payout_accruals a join payouts po on po.id = a.payout_id
        where a.order_id = ${orderId} and po.status <> 'due')
    + (select count(*) from partner_commissions c where c.order_id = ${orderId} and c.status = 'paid') as n`,
    )
    .then((r) => r.rows);
  return Number(row?.n ?? 0) > 0;
}

async function jobRunning(tx: DbExecutor, orderId: string): Promise<boolean> {
  const [running] = await tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(
      and(eq(schema.jobs.orderId, orderId), isNotNull(schema.jobs.startedAt), isNull(schema.jobs.finishedAt)),
    )
    .limit(1);
  return running !== undefined;
}

/**
 * «Закрыть заказ» (rule 2): all of the order's money went back, so it is lost, with the reason
 * the owner picked, as the board's «Потерян». Its other refunds that waited for the money are
 * closed with it (`closeOrderRefunds`). Its shares are gone already (an advance has none; a paid
 * order lost them in `unpayOrder`; one that waited lost them when it stopped being paid).
 */
async function closeOrderAsLost(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  order: LockedOrder,
  status: Refundable,
  lostReason: RefusalReason,
  now: Date,
): Promise<void> {
  await closeOrderRefunds(tx, audit, "owner", actorId, order, lostReason, now);
  await tx
    .update(schema.orders)
    .set({ status: "lost", lostReason, paidAt: null, updatedAt: now })
    .where(eq(schema.orders.id, order.id));
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu: `Заказ ${orderNumber(order.number)} потерян: ${REFUSAL_RU[lostReason]}; клиенту возвращены все деньги`,
    diff: {
      before: { status, paidAt: order.paidAt?.toISOString() ?? null },
      after: { status: "lost", lostReason, paidAt: null },
    },
  });
}

/**
 * «Уменьшить сумму» (rule 2, a discount or a compensation): the order's amount goes down by the
 * refund and its state stays. A paid order's shares follow the new figures (rule 3), none of them
 * paid out yet (`PAID_SHARES` before): each installer accrual is what it would accrue now at its
 * own pay model and share, its payout moved by the difference; the partner gets one automatic
 * correction naming the refund, the difference of the two targets
 * (`percentOf(min(received, amount), rate)` after less before), so the owner's own corrections
 * stay; the margin is taken again.
 */
async function reduceOrderAmount(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: LockedOrder,
  refundId: string,
  money: {
    status: Refundable;
    oldFinal: number;
    newFinal: number;
    oldReceived: number;
    newReceived: number;
    whyRu: string;
    now: Date;
  },
): Promise<void> {
  const { status, oldFinal, newFinal, whyRu, now } = money;
  const label = orderNumber(order.number);
  await tx
    .update(schema.orders)
    .set({ finalAmountCents: newFinal, updatedAt: now })
    .where(eq(schema.orders.id, order.id));
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu: `Сумма заказа ${label}: ${formatMoney(oldFinal)} → ${formatMoney(newFinal)} (${whyRu})`,
    diff: { before: { finalAmountCents: oldFinal }, after: { finalAmountCents: newFinal, refundId } },
  });
  if (status !== "paid") return;

  // Installers, person by person in user-id order, as an accrual locks their payouts.
  const accruals = await tx
    .select({
      id: schema.payoutAccruals.id,
      payoutId: schema.payoutAccruals.payoutId,
      userId: schema.payoutAccruals.userId,
      amountCents: schema.payoutAccruals.amountCents,
      baseCents: schema.payoutAccruals.baseCents,
      modelType: schema.payModels.type,
      modelParams: schema.payModels.params,
      orderShareBp: schema.orderInstallers.shareBp,
      name: schema.users.name,
    })
    .from(schema.payoutAccruals)
    .innerJoin(schema.payModels, eq(schema.payModels.id, schema.payoutAccruals.payModelId))
    .innerJoin(schema.users, eq(schema.users.id, schema.payoutAccruals.userId))
    .leftJoin(
      schema.orderInstallers,
      and(
        eq(schema.orderInstallers.orderId, schema.payoutAccruals.orderId),
        eq(schema.orderInstallers.userId, schema.payoutAccruals.userId),
      ),
    )
    .where(eq(schema.payoutAccruals.orderId, order.id))
    .orderBy(schema.payoutAccruals.userId, schema.payoutAccruals.payoutId);
  for (const row of accruals) {
    const terms = payModelTerms(row.modelType, row.modelParams);
    if (terms.type !== "pct_of_job") continue;
    const before = Number(row.amountCents);
    // A paid order's installer has its team row; without it the share is unknown, never the whole.
    if (row.orderShareBp === null)
      throw new RefundError("PAID_SHARES", `The order's team has no row for ${row.name}`);
    const after = shareOfShare(newFinal, terms.shareBp, row.orderShareBp);
    const [payout] = await tx
      .select({ status: schema.payouts.status, amountCents: schema.payouts.amountCents })
      .from(schema.payouts)
      .where(eq(schema.payouts.id, row.payoutId))
      .for("update");
    if (payout?.status !== "due")
      throw new RefundError("PAID_SHARES", `The payout of ${row.name} is no longer due`);
    if (after === before && Number(row.baseCents) === newFinal) continue;
    // A payout that holds a withholding can be left below what it withholds (S1c-2): that part
    // goes back first, and the overpayment is open again for it.
    if (after < before)
      await releaseWithholdings(
        tx,
        audit,
        { id: row.payoutId, amountCents: Number(payout.amountCents), userId: row.userId, name: row.name },
        before - after,
        now,
      );
    await tx
      .update(schema.payoutAccruals)
      .set({ amountCents: after, baseCents: newFinal })
      .where(eq(schema.payoutAccruals.id, row.id));
    await tx
      .update(schema.payouts)
      .set({ amountCents: sql`${schema.payouts.amountCents} + ${after - before}`, updatedAt: now })
      .where(eq(schema.payouts.id, row.payoutId));
    audit.record({
      section: "finance",
      action: "update",
      entityType: "payout_accrual",
      entityId: row.id,
      summaryRu: `Начисление ${row.name} за заказ ${label}: ${formatMoney(before)} → ${formatMoney(after)} (${whyRu})`,
      diff: {
        before: {
          amountCents: before,
          baseCents: Number(row.baseCents),
          payoutCents: Number(payout.amountCents),
        },
        after: {
          amountCents: after,
          baseCents: newFinal,
          payoutCents: Number(payout.amountCents) + after - before,
          refundId,
        },
      },
    });
  }

  // The partner: one automatic correction, the difference of the two targets.
  const [accrual] = await tx
    .select({
      id: schema.partnerCommissions.id,
      partnerId: schema.partnerCommissions.partnerId,
      baseCents: schema.partnerCommissions.baseCents,
      rateBp: schema.partnerCommissions.rateBp,
      status: schema.partnerCommissions.status,
    })
    .from(schema.partnerCommissions)
    .where(
      and(
        eq(schema.partnerCommissions.orderId, order.id),
        eq(schema.partnerCommissions.kind, "accrual"),
        sql`${schema.partnerCommissions.status} <> 'cancelled'`,
      ),
    )
    .for("update");
  if (accrual) {
    if (accrual.status !== "accrued")
      throw new RefundError("PAID_SHARES", "The partner's commission is paid out already");
    const target = (received: number, amount: number) =>
      percentOf(Math.min(received, amount), accrual.rateBp);
    const delta = target(money.newReceived, newFinal) - target(money.oldReceived, oldFinal);
    // The owner's own corrections may already take the order's total near 0; as
    // `correctPartnerCommission`, the total never goes below 0 (it would come off the partner's
    // other orders at the next payout). The owner changes or cancels that correction first.
    if (delta < 0) {
      const [live] = await tx
        .execute<{ total: string }>(
          sql`select coalesce(sum(amount_cents), 0) as total from partner_commissions
            where order_id = ${order.id} and status <> 'cancelled'`,
        )
        .then((r) => r.rows);
      if (Number(live?.total ?? 0) + delta < 0)
        throw new RefundError(
          "PARTNER_BELOW_ZERO",
          `The partner's commission for order ${label} would go below zero`,
        );
    }
    // A discount of a few centavos can round to the same commission: no correction is written,
    // and the accrual's base then stays above the new amount. The nightly check reads the
    // order's reduce_amount refund for that (books-check.ts, commission_amount).
    if (delta !== 0) {
      const correction = {
        partnerId: accrual.partnerId,
        orderId: order.id,
        baseCents: Number(accrual.baseCents),
        rateBp: accrual.rateBp,
        amountCents: delta,
        status: "accrued" as const,
        kind: "correction" as const,
        reason: `возврат клиенту ${formatMoney(money.oldReceived - money.newReceived)}`,
        refundId,
        createdAt: now,
        updatedAt: now,
      };
      const [row] = await tx
        .insert(schema.partnerCommissions)
        .values(correction)
        .returning({ id: schema.partnerCommissions.id });
      audit.record({
        section: "partners",
        action: "create",
        entityType: "partner_commission",
        entityId: row!.id,
        summaryRu: `Комиссия партнёру за заказ ${label} уменьшена на ${formatMoney(-delta)}: сумма заказа ${formatMoney(oldFinal)} → ${formatMoney(newFinal)} (${whyRu})`,
        diff: { after: { ...correction, createdAt: now.toISOString(), updatedAt: now.toISOString() } },
      });
    }
  }

  // In a savepoint, as when the order is paid: a margin that cannot be taken never stops the
  // refund from being recorded; the nightly recompute takes it.
  await snapshotOnClose(tx, audit, order.id, now);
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
  if (!(ACTIONS as readonly string[]).includes(request.orderAction))
    throw new RefundError("INVALID", "Unknown order action");
  if (
    request.orderAction === "close_order" &&
    !(refusalReasons as readonly string[]).includes(request.lostReason ?? "")
  )
    throw new RefundError("INVALID", "Closing the order needs the reason it is lost");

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
    // «Закрыть заказ» only once all of its money is back (rule 2: a full refund, as lost).
    if (request.orderAction === "close_order" && receivedAfter !== 0)
      throw new RefundError("ACTION", `Order ${label} still holds ${receivedAfter}: it cannot be closed`);
    // «Уменьшить сумму» keeps an amount above zero; an order left with nothing is closed instead.
    // The amount never goes below what the order still holds (a client who paid above it keeps
    // that much paid).
    if (
      request.orderAction === "reduce_amount" &&
      reducedFinal(order.finalAmountCents, cents, receivedAfter) <= 0
    )
      throw new RefundError("ACTION", `Order ${label} would be left with no amount: close it`);
    if (request.orderAction === "close_order" || request.orderAction === "reduce_amount") {
      // Shares already paid out would become an overpayment the owner decides on: S1c.
      if (await hasPaidShares(tx, order.id))
        throw new RefundError(
          "PAID_SHARES",
          `Order ${label} has pay or commission already paid out; that waits for overpayments (S1c)`,
        );
      if (request.orderAction === "close_order" && (await jobRunning(tx, order.id)))
        throw new RefundError("JOB_IN_PROGRESS", `Order ${label} has a job under way`);
    }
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
    summaryRu: `Возврат клиенту ${order ? `по заказу ${label}` : "по Pix без заказа"}: ${how} ${formatMoney(cents)} из ${formatMoney(Number(payment.amountCents))}, записал владелец. ${ACTION_RU[request.orderAction]}. Причина: ${reason}`,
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

  // A Pix on no order sent back in full leaves nothing to match: its inbox row is settled.
  if (!order && cents === refundable) await settleInbox(tx, audit, actorId, payment.id, reason, now);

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

  if (request.orderAction === "close_order") {
    const unpaid =
      status === "paid" ? await unpayOrder(tx, audit, order, payment.id, whyRu, now, refund.id) : null;
    // `hasPaidShares` read without locks; a payout paid since then is refused here, under them.
    if (unpaid && unpaid.pay.paid.length > 0)
      throw new RefundError(
        "PAID_SHARES",
        `Order ${label} has pay already paid out; that waits for overpayments (S1c)`,
      );
    await closeOrderAsLost(tx, audit, actorId, order, status, request.lostReason!, now);
    return {
      refundId: refund.id,
      orderNumber: label,
      orderStatus: "lost",
      receivedCents: 0,
      dueCents: 0,
      closedChargeTxid,
      unpaid,
    };
  }

  const oldFinal = order.finalAmountCents!;
  const finalCents =
    request.orderAction === "reduce_amount" ? reducedFinal(oldFinal, cents, receivedAfter) : oldFinal;
  if (request.orderAction === "reduce_amount")
    await reduceOrderAmount(tx, audit, order, refund.id, {
      status,
      oldFinal,
      newFinal: finalCents,
      oldReceived: receivedAfter + cents,
      newReceived: receivedAfter,
      whyRu,
      now,
    });
  // A lower amount can still leave the order owing: one that had only the refunded money waits
  // for it again (`partially_paid` with nothing received is refused by the database).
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
    if (status === "paid") unpaid = await unpayOrder(tx, audit, order, payment.id, whyRu, now, refund.id);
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
  // A typed refund matched into a bank refund whose rest the bank's own row holds (S1d-6) is the bank's
  // money too: cancelling it would lose the part it stands for.
  const [mixed] = await tx
    .select({ id: schema.paymentRefundClashes.id })
    .from(schema.paymentRefundClashMatches)
    .innerJoin(
      schema.paymentRefundClashes,
      eq(schema.paymentRefundClashes.id, schema.paymentRefundClashMatches.clashId),
    )
    .innerJoin(
      schema.paymentRefunds,
      eq(schema.paymentRefunds.id, schema.paymentRefundClashes.resolvedRefundId),
    )
    .where(
      and(
        eq(schema.paymentRefundClashMatches.refundId, refund.id),
        isNull(schema.paymentRefundClashMatches.releasedAt),
        eq(schema.paymentRefunds.source, "bank"),
      ),
    );
  if (mixed)
    throw new RefundError(
      "NOT_CANCELLABLE",
      `Refund ${refund.id} is a part of a bank refund whose rest is booked: the bank confirmed it`,
    );
  if (refund.orderAction === "close_order" || refund.orderAction === "reduce_amount")
    throw new RefundError(
      "NOT_CANCELLABLE",
      `A refund decided as ${refund.orderAction} changed the order and stays`,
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

  // A stray Pix whose full refund is cancelled waits in the inbox again.
  if (!order) await reopenInbox(tx, audit, payment.id, reason);

  // A clash the owner matched to this refund (S1d-5) waits again: the bank's refund is the money now.
  await reopenMatchedClashes(tx, audit, refund.id, label, now);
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
        clash?.lastRefundId ?? null,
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
    return { bankAnswered: false, booked: 0, bookedCents: 0, stillWaiting: open, lastRefundId: null };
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
    lastRefundId: result.booked.at(-1)?.refundId ?? null,
  };
}

/** The amount of the order's active Pix QR, or null when it has none. */
async function activeChargeCents(tx: DbExecutor, orderId: string): Promise<number | null> {
  const [charge] = await tx
    .select({ amountCents: schema.pixCharges.amountCents })
    .from(schema.pixCharges)
    .where(and(eq(schema.pixCharges.orderId, orderId), eq(schema.pixCharges.status, "active")));
  return charge ? Number(charge.amountCents) : null;
}

/** Orders that still wait for money: an earlier decision may change only there. */
const WAITING = ["job_scheduled", "awaiting_payment", "partially_paid"] as const;

/**
 * The owner's later decision on a refund (rule 2; design § "The order's action after a refund"):
 * an `await_payment` refund becomes `reduce_amount` or `close_order` while its order still waits
 * for the money (a client who never pays again), and a bank refund still undecided (S1d) gets any
 * of the three. Every other decision is final (`NOT_DECIDABLE`), as is a refund cancelled as a
 * mistake. The money is back already: its minus line is in the books, the order already waits
 * (an order that was paid lost its unpaid shares then, `unpayOrder`), so nothing is taken twice.
 *
 * - `await_payment` (an undecided bank refund only): the decision is written; the order stays as
 *   it is, and its active QR is withdrawn only when it does not show what is due. An order the
 *   client has paid again meanwhile takes this one too (the money did go back): only the decision
 *   is written, so the nightly check no longer lists it.
 * - `reduce_amount`: the amount goes down by the refund, never below the money the order still
 *   holds and never to zero (`ACTION`); its state follows its money. An order that now holds its
 *   amount turns paid and `onOrderPaid` accrues afresh on the new amount (installer, partner,
 *   margin), as when the money comes; otherwise it waits for the rest, with no shares.
 * - `close_order`: only once the order holds no money (`ACTION`), with the reason it is lost, not
 *   while a visit is under way (`JOB_IN_PROGRESS`) or pay or commission of it is paid out
 *   (`PAID_SHARES`, S1c); its other waiting refunds are closed with it.
 *
 * Locks as `recordRefund`: the Pix's lock, the order, the payment, then the refund.
 */
export async function decideRefund(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  actorId: string,
  request: DecideRefundRequest,
  now: Date = new Date(),
): Promise<DecidedRefund> {
  await ownerThenServer(tx, actorId);
  if (!UUID.test(request.refundId)) throw new RefundError("NOT_FOUND", "No such refund");
  const reason = normalize(request.reason);
  if (reason.length < REFUND_REASON_MIN || reason.length > REFUND_REASON_MAX)
    throw new RefundError("INVALID", `The reason takes ${REFUND_REASON_MIN}–${REFUND_REASON_MAX} characters`);
  if (!(["await_payment", "reduce_amount", "close_order"] as const).includes(request.orderAction))
    throw new RefundError("INVALID", "Unknown order action");
  if (
    request.orderAction === "close_order" &&
    !(refusalReasons as readonly string[]).includes(request.lostReason ?? "")
  )
    throw new RefundError("INVALID", "Closing the order needs the reason it is lost");

  const [found] = await tx
    .select({ paymentId: schema.paymentRefunds.paymentId })
    .from(schema.paymentRefunds)
    .where(eq(schema.paymentRefunds.id, request.refundId));
  if (!found) throw new RefundError("NOT_FOUND", "No such refund");
  const { order } = await lockPayment(tx, found.paymentId);
  const [refund] = await tx
    .select()
    .from(schema.paymentRefunds)
    .where(eq(schema.paymentRefunds.id, request.refundId))
    .for("update");
  if (refund.reversedAt || refund.orderAction !== request.expectedOrderAction)
    throw new RefundError("STALE", `Refund ${refund.id} changed since the page was loaded`);
  if (!order || refund.orderId !== order.id)
    throw new RefundError("NOT_DECIDABLE", "A refund on no order has nothing to decide");
  const label = orderNumber(order.number);
  // Only «ждать доплату», or a bank refund not decided yet, changes; and only to something new.
  if (
    (refund.orderAction !== "await_payment" && refund.orderAction !== null) ||
    request.orderAction === refund.orderAction
  )
    throw new RefundError("NOT_DECIDABLE", `Refund ${refund.id} is decided as ${refund.orderAction}`);
  // A bank refund not decided yet on an order the client has paid again: the money did go back,
  // so «ждать доплату» only writes the decision (nothing else changes); the other two are final.
  const paidAgain =
    order.status === "paid" && refund.orderAction === null && request.orderAction === "await_payment";
  if (
    (!(WAITING as readonly string[]).includes(order.status) && !paidAgain) ||
    order.finalAmountCents === null
  )
    throw new RefundError(
      "NOT_DECIDABLE",
      `Order ${label} is ${order.status}: the decision on its refund is final`,
    );
  if (order.paidOverrideBy || (await hadOverride(tx, order.id)))
    throw new RefundError("OVERRIDE_ORDER", `Order ${label} was marked paid by hand`);

  const status = order.status as Refundable;
  const oldFinal = order.finalAmountCents;
  const cents = Number(refund.amountCents);
  const received = (await receivedOf(tx, order.id)).receivedCents;
  const newFinal =
    request.orderAction === "reduce_amount" ? reducedFinal(oldFinal, cents, received) : oldFinal;
  if (request.orderAction === "reduce_amount" && newFinal <= 0)
    throw new RefundError("ACTION", `Order ${label} would be left with no amount: close it`);
  if (request.orderAction === "close_order") {
    if (received !== 0)
      throw new RefundError("ACTION", `Order ${label} still holds ${received}: it cannot be closed`);
    if (await jobRunning(tx, order.id))
      throw new RefundError("JOB_IN_PROGRESS", `Order ${label} has a job under way`);
  }
  if (request.orderAction !== "await_payment" && (await hasPaidShares(tx, order.id)))
    throw new RefundError(
      "PAID_SHARES",
      `Order ${label} has pay or commission already paid out; that waits for overpayments (S1c)`,
    );

  // The active QR shows the old amount once the amount changes or the order closes. «Ждать
  // доплату» changes neither: its QR goes only when it does not show what is due now.
  let closedChargeTxid: string | null = null;
  const qrStale =
    request.orderAction !== "await_payment" ||
    (await activeChargeCents(tx, order.id)) !== oldFinal - received;
  if ((status === "awaiting_payment" || status === "partially_paid") && qrStale)
    closedChargeTxid = await withdrawQr(
      tx,
      audit,
      provider,
      order,
      now,
      "сумма к оплате изменилась: решение по возврату",
    );

  const decision = {
    orderAction: request.orderAction,
    decidedBy: actorId,
    decidedAt: now,
    // The owner's own refund keeps the reason it was recorded with; a bank refund takes this one.
    reason: refund.reason ?? reason,
  };
  await tx.update(schema.paymentRefunds).set(decision).where(eq(schema.paymentRefunds.id, refund.id));
  audit.record({
    section: "finance",
    action: "update",
    entityType: "payment_refund",
    entityId: refund.id,
    summaryRu: `Возврат ${formatMoney(cents)} по заказу ${label}: ${
      refund.orderAction === null ? "решение владельца" : "решение изменено"
    }. ${ACTION_RU[request.orderAction]}. Причина: ${reason}`,
    diff: {
      before: { orderAction: refund.orderAction, decidedBy: refund.decidedBy },
      after: { ...decision, decidedAt: now.toISOString(), decisionReason: reason },
    },
  });

  if (request.orderAction === "close_order") {
    await closeOrderAsLost(tx, audit, actorId, order, status, request.lostReason!, now);
    return {
      refundId: refund.id,
      orderNumber: label,
      orderStatus: "lost",
      receivedCents: 0,
      dueCents: 0,
      closedChargeTxid,
      paid: null,
    };
  }

  const whyRu = `решение по возврату ${formatMoney(cents)}: ${reason}`;
  if (newFinal !== oldFinal) {
    await tx
      .update(schema.orders)
      .set({ finalAmountCents: newFinal, updatedAt: now })
      .where(eq(schema.orders.id, order.id));
    audit.record({
      section: "orders",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: `Сумма заказа ${label}: ${formatMoney(oldFinal)} → ${formatMoney(newFinal)} (${whyRu})`,
      diff: {
        before: { finalAmountCents: oldFinal },
        after: { finalAmountCents: newFinal, refundId: refund.id },
      },
    });
  }
  const next = stateOf(status, received, newFinal);
  let paid: OrderPaidResult | null = null;
  if (next !== status) {
    const money = await receivedOf(tx, order.id);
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
      summaryRu: `Заказ ${label}: ${STATUS_RU[status]} → ${STATUS_RU[next]}, получено ${formatMoney(received)} из ${formatMoney(newFinal)} (${whyRu})`,
      diff: {
        before: { status },
        after: {
          status: next,
          paidAt: paidAt?.toISOString() ?? null,
          receivedCents: received,
          finalAmountCents: newFinal,
        },
      },
    });
    // The order holds its new amount: its shares and margin come as when the money comes.
    if (next === "paid") paid = await onOrderPaid(tx, audit, order.id, now);
  }
  return {
    refundId: refund.id,
    orderNumber: label,
    orderStatus: next,
    receivedCents: received,
    dueCents: Math.max(0, newFinal - received),
    closedChargeTxid,
    paid,
  };
}

/** Matching a bank refund that did not fit to the refund the owner typed for it (S1d-5). */
export interface MatchClashRequest {
  clashId: string;
  /** The typed refund the devolução is (or the first of them). */
  refundId: string;
  /**
   * More typed refunds of the same payment when the bank returned them as one sum (S1d-6): the
   * devolução takes what is left of each, in this order after `refundId`, and every one must take a
   * part of it.
   */
  moreRefundIds?: string[];
  /** The clash's amount as the screen showed it. */
  expectedAmountCents: number;
  /**
   * The typed refunds are only a part of the devolução and the rest is other money (S1d-6): the rest
   * is booked as the bank's refund, with its books line, and the order follows. Without it, the typed
   * refunds must make the devolução's whole amount.
   */
  restIsOther?: boolean;
  /**
   * The owner says the typed refunds went back by Pix though they were typed with another method
   * (the form opens on cash): they become Pix refunds, with their books lines. Without it, only
   * refunds typed as Pix can be matched.
   */
  wasPix?: boolean;
}

export interface MatchedClash {
  clashId: string;
  refundId: string;
  /** Each typed refund the devolução was matched to, with the part it took. */
  parts: { refundId: string; amountCents: number }[];
  /** The rest booked as the bank's refund (`restIsOther`), or null. */
  rest: {
    refundId: string;
    amountCents: number;
    orderStatus: string | null;
    receivedCents: number | null;
  } | null;
  paymentId: string;
  orderNumber: string | null;
  amountCents: number;
}

/**
 * The owner says that a bank refund kept as a clash (S1d-1: it did not fit beside the payment's
 * live refunds; S1d-5: it was held for typed money it may be) is money they typed: one refund,
 * whole or a part of it, or several refunds the bank returned as one sum (S1d-6). Each typed refund
 * gives the devolução what of it no clash is matched to yet, in the order given, and the parts must
 * make the devolução's amount exactly; each part is a `payment_refund_clash_matches` row. The clash
 * closes (`resolved_refund_id` the first refund) and the devolução is never booked or kept again
 * (`bookBankRefunds` counts a closed clash as done). The money went back once, as typed: the order
 * and the amounts in the books stay; only refunds typed with another method become Pix, with their
 * books lines, when the owner says so (`wasPix`). Only the active owner (checked here), inside the
 * caller's `withAudit`; the writes are the server's. Every refund must be on the same payment, live
 * and from the owner. A refund decided «закрыть заказ» or «уменьшить сумму» cannot be cancelled, so
 * this is the only way to clear such a clash; one that can be cancelled may be matched too.
 * Cancelling a matched refund later opens its clashes again (`cancelRefund`).
 */
export async function matchClash(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: MatchClashRequest,
  now: Date = new Date(),
): Promise<MatchedClash> {
  await ownerThenServer(tx, actorId);
  if (!UUID.test(request.clashId)) throw new RefundError("NOT_FOUND", "No such clash");
  const refundIds = [request.refundId, ...(request.moreRefundIds ?? [])];
  if (refundIds.some((id) => !UUID.test(id))) throw new RefundError("NOT_FOUND", "No such refund");
  if (new Set(refundIds).size !== refundIds.length)
    throw new RefundError("INVALID", "A typed refund is named twice");
  const [found] = await tx
    .select({ paymentId: schema.paymentRefundClashes.paymentId })
    .from(schema.paymentRefundClashes)
    .where(eq(schema.paymentRefundClashes.id, request.clashId));
  if (!found) throw new RefundError("NOT_FOUND", "No such clash");
  const { order, payment } = await lockPayment(tx, found.paymentId);
  const [clash] = await tx
    .select()
    .from(schema.paymentRefundClashes)
    .where(eq(schema.paymentRefundClashes.id, request.clashId))
    .for("update");
  const cents = Number(clash.amountCents);
  if (clash.resolvedAt || cents !== request.expectedAmountCents)
    throw new RefundError("STALE", `Clash ${clash.id} changed since the page was loaded`);
  const refunds = await tx
    .select()
    .from(schema.paymentRefunds)
    .where(inArray(schema.paymentRefunds.id, refundIds))
    .orderBy(schema.paymentRefunds.id)
    .for("update");
  const byId = new Map(refunds.map((r) => [r.id, r]));
  const left = new Map((await typedLeft(tx, payment.id)).map((r) => [r.id, r.leftCents]));
  const parts: { refundId: string; amountCents: number; method: RefundMethod }[] = [];
  let rest = cents;
  for (const id of refundIds) {
    const refund = byId.get(id);
    if (!refund || refund.paymentId !== payment.id)
      throw new RefundError("NOT_FOUND", "No such refund of this payment");
    if (refund.reversedAt) throw new RefundError("STALE", `Refund ${refund.id} was cancelled`);
    if (refund.source !== "owner")
      throw new RefundError("NOT_MATCHABLE", "Only a refund the owner typed can be the bank's");
    if (refund.method !== "pix" && !request.wasPix)
      throw new RefundError(
        "NOT_MATCHABLE",
        `Refund ${refund.id} was typed as ${refund.method}: say that it went back by Pix to match it`,
      );
    const take = Math.min(left.get(id) ?? 0, rest);
    if (take <= 0)
      throw new RefundError(
        "NOT_MATCHABLE",
        rest === 0
          ? `Refund ${refund.id} is not needed: the bank's ${cents} cents is covered before it`
          : `Refund ${refund.id} has nothing left that no bank refund is matched to`,
      );
    parts.push({ refundId: id, amountCents: take, method: refund.method as RefundMethod });
    rest -= take;
  }
  if (rest > 0 && !request.restIsOther)
    throw new RefundError(
      "NOT_MATCHABLE",
      `The bank's ${cents} cents is more than the ${cents - rest} cents of these typed refunds not matched yet`,
    );
  for (const part of parts)
    if (part.method !== "pix") await retypeAsPix(tx, audit, part.refundId, part.method);
  await tx.insert(schema.paymentRefundClashMatches).values(
    parts.map((part) => ({
      clashId: clash.id,
      refundId: part.refundId,
      amountCents: part.amountCents,
      matchedBy: actorId,
    })),
  );
  const label = order ? orderNumber(order.number) : null;
  let booked: MatchedClash["rest"] = null;
  if (rest > 0) {
    // The rest is the bank's own money: booked as its refund under the devolução's id, which closes
    // the clash with it; it must still fit beside the payment's live refunds.
    const result = await bookBankRefunds(
      tx,
      audit,
      {
        e2eId: payment.e2eId!,
        refunds: [
          {
            id: clash.bankRefundId,
            amountCents: rest,
            status: "DEVOLVIDO",
            // The bank's own time when it sent one; else the booking dates it as read now (bankTime false).
            ...(clash.bankRefundedAt && { refundedAt: clash.bankRefundedAt }),
          },
        ],
      },
      {
        id: payment.id,
        amountCents: Number(payment.amountCents),
        paidAt: payment.paidAt,
        orderId: payment.orderId,
      },
      order,
      now,
      new Set([clash.bankRefundId]),
    );
    const [row] = result.booked;
    if (!row)
      throw new RefundError(
        "NOT_MATCHABLE",
        `The rest of ${rest} cents does not fit beside the payment's live refunds`,
      );
    const after = order ? await applyBankRefunds(tx, audit, order, payment.id, result.booked, now) : null;
    booked = {
      refundId: row.refundId,
      amountCents: rest,
      orderStatus: after?.orderStatus ?? null,
      receivedCents: after?.receivedCents ?? null,
    };
  } else
    await tx
      .update(schema.paymentRefundClashes)
      .set({ resolvedAt: now, resolvedRefundId: request.refundId, updatedAt: now })
      .where(eq(schema.paymentRefundClashes.id, clash.id));
  const days = refundIds.map((id) => localDate(byId.get(id)!.refundedAt));
  audit.record({
    section: "finance",
    action: "update",
    entityType: "payment_refund_clash",
    entityId: clash.id,
    summaryRu: `Возврат банка ${formatMoney(cents)} по Pix ${label ? `заказа ${label}` : "без заказа"} — ${
      parts.length === 1
        ? `это возврат, записанный вручную ${days[0]}`
        : `это ${refundsRu(parts.length)}, записанные вручную (${parts.map((p, n) => `${days[n]}: ${formatMoney(p.amountCents)}`).join(", ")})`
    }: второй раз не записан${rest > 0 ? `, остаток ${formatMoney(rest)} записан как возврат банка` : ""}`,
    diff: {
      before: { resolvedAt: null },
      after: {
        resolvedAt: now.toISOString(),
        refundId: request.refundId,
        parts: parts.map((p) => ({ refundId: p.refundId, amountCents: p.amountCents })),
        restBookedAs: booked?.refundId ?? null,
        restCents: rest,
        matchedBy: actorId,
        bankRefundId: clash.bankRefundId,
        paymentId: payment.id,
      },
    },
  });
  return {
    clashId: clash.id,
    refundId: request.refundId,
    parts: parts.map((p) => ({ refundId: p.refundId, amountCents: p.amountCents })),
    rest: booked,
    paymentId: payment.id,
    orderNumber: label,
    amountCents: cents,
  };
}

/**
 * Clashes matched to a typed refund that is being cancelled wait again, to be read from the bank:
 * every match of those clashes is released, also with the other typed refunds of a sum (S1d-6).
 */
async function reopenMatchedClashes(
  tx: DbExecutor,
  audit: AuditRecorder,
  refundId: string,
  label: string | null,
  now: Date,
): Promise<void> {
  const mine = await tx
    .select({ clashId: schema.paymentRefundClashMatches.clashId })
    .from(schema.paymentRefundClashMatches)
    .where(
      and(
        eq(schema.paymentRefundClashMatches.refundId, refundId),
        isNull(schema.paymentRefundClashMatches.releasedAt),
      ),
    );
  const clashIds = [...new Set(mine.map((m) => m.clashId))];
  if (clashIds.length === 0) return;
  const released = await tx
    .update(schema.paymentRefundClashMatches)
    .set({ releasedAt: now, updatedAt: now })
    .where(
      and(
        inArray(schema.paymentRefundClashMatches.clashId, clashIds),
        isNull(schema.paymentRefundClashMatches.releasedAt),
      ),
    )
    .returning({
      clashId: schema.paymentRefundClashMatches.clashId,
      refundId: schema.paymentRefundClashMatches.refundId,
      amountCents: schema.paymentRefundClashMatches.amountCents,
    });
  const reopened = await tx
    .update(schema.paymentRefundClashes)
    .set({ resolvedAt: null, resolvedRefundId: null, updatedAt: now })
    .where(inArray(schema.paymentRefundClashes.id, clashIds))
    .returning({ id: schema.paymentRefundClashes.id, amountCents: schema.paymentRefundClashes.amountCents });
  for (const clash of reopened)
    audit.record({
      section: "finance",
      action: "update",
      entityType: "payment_refund_clash",
      entityId: clash.id,
      summaryRu: `Возврат банка ${formatMoney(Number(clash.amountCents))} по Pix ${
        label ? `заказа ${label}` : "без заказа"
      } снова ждёт: записанный вручную возврат, с которым он был сопоставлен, отменён`,
      diff: {
        before: {
          refundId,
          parts: released
            .filter((m) => m.clashId === clash.id)
            .map((m) => ({ refundId: m.refundId, amountCents: Number(m.amountCents) })),
        },
        after: { resolvedAt: null },
      },
    });
}

/** A typed refund that the owner says went back by Pix: the refund and its books line say so. */
async function retypeAsPix(
  tx: DbExecutor,
  audit: AuditRecorder,
  refundId: string,
  method: RefundMethod,
): Promise<void> {
  await tx.update(schema.paymentRefunds).set({ method: "pix" }).where(eq(schema.paymentRefunds.id, refundId));
  audit.record({
    section: "finance",
    action: "update",
    entityType: "payment_refund",
    entityId: refundId,
    summaryRu: `Возврат записан как «${REFUND_METHOD_RU[method]}», а ушёл по Pix из банка: исправлено`,
    diff: { before: { method }, after: { method: "pix" } },
  });
  const lines = await tx
    .select({
      id: schema.ledgerEntries.id,
      method: schema.ledgerEntries.method,
      description: schema.ledgerEntries.description,
    })
    .from(schema.ledgerEntries)
    .where(and(eq(schema.ledgerEntries.refundId, refundId), isNull(schema.ledgerEntries.deletedAt)));
  const was = ` · ${REFUND_METHOD_RU[method]}`;
  for (const line of lines) {
    const description = line.description.endsWith(was)
      ? `${line.description.slice(0, -was.length)} · ${REFUND_METHOD_RU.pix}`
      : line.description;
    await tx
      .update(schema.ledgerEntries)
      .set({ method: "pix", description, updatedAt: new Date() })
      .where(eq(schema.ledgerEntries.id, line.id));
    audit.record({
      section: "finance",
      action: "update",
      entityType: "ledger_entry",
      entityId: line.id,
      summaryRu: `Возврат: способ «${REFUND_METHOD_RU[method]}» → «${REFUND_METHOD_RU.pix}»`,
      diff: {
        before: { method: line.method, description: line.description },
        after: { method: "pix", description },
      },
    });
  }
}

/** The owner's word that a held or waiting bank refund is other money than what they typed (S1d-5). */
export interface OtherMoneyRequest {
  clashId: string;
  expectedAmountCents: number;
}

export interface OtherMoneyBooked {
  clashId: string;
  /** The bank answered with the Pix. */
  bankAnswered: boolean;
  /** The devolução was booked now; false when it still does not fit beside the payment's refunds. */
  booked: boolean;
  refundId: string | null;
  orderStatus: string | null;
  receivedCents: number | null;
}

/**
 * The owner says that a bank refund kept as a clash is not a refund they typed: the Pix is read from
 * the bank by its EndToEndId in this request and the devolução booked as any bank refund
 * (`bookBankRefunds` with it as other money, so no typed refund holds it),
 * the order's state following (`applyBankRefunds`). If it still does not fit beside the payment's
 * live refunds it stays waiting; if the bank does not answer, nothing changes (`PIX_UNAVAILABLE`).
 * Only the active owner, inside the caller's `withAudit`; the writes are the server's.
 */
export async function bookClashAsOther(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  actorId: string,
  request: OtherMoneyRequest,
  now: Date = new Date(),
): Promise<OtherMoneyBooked> {
  await ownerThenServer(tx, actorId);
  if (!UUID.test(request.clashId)) throw new RefundError("NOT_FOUND", "No such clash");
  const [found] = await tx
    .select({ paymentId: schema.paymentRefundClashes.paymentId })
    .from(schema.paymentRefundClashes)
    .where(eq(schema.paymentRefundClashes.id, request.clashId));
  if (!found) throw new RefundError("NOT_FOUND", "No such clash");
  const { order, payment } = await lockPayment(tx, found.paymentId);
  const [clash] = await tx
    .select()
    .from(schema.paymentRefundClashes)
    .where(eq(schema.paymentRefundClashes.id, request.clashId))
    .for("update");
  if (clash.resolvedAt || Number(clash.amountCents) !== request.expectedAmountCents)
    throw new RefundError("STALE", `Clash ${clash.id} changed since the page was loaded`);
  let pix = null;
  try {
    pix = payment.e2eId ? await provider.getReceivedPix(payment.e2eId) : null;
  } catch (error) {
    console.error("[pix] other money: the bank did not answer:", (error as Error).name);
  }
  if (!pix || pix.e2eId !== payment.e2eId)
    throw new RefundError("PIX_UNAVAILABLE", "The bank did not answer; nothing was written");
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
    new Set([clash.bankRefundId]),
  );
  const mine = result.booked.find((b) => b.bankRefundId === clash.bankRefundId) ?? null;
  const after = order ? await applyBankRefunds(tx, audit, order, payment.id, result.booked, now) : null;
  return {
    clashId: clash.id,
    bankAnswered: true,
    booked: mine !== null,
    refundId: mine?.refundId ?? null,
    orderStatus: after?.orderStatus ?? null,
    receivedCents: after?.receivedCents ?? null,
  };
}
