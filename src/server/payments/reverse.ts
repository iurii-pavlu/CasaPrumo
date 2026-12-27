/**
 * Cancelling a payment recorded by mistake (S1a, docs/plans/s1-refunds.md,
 * the owner's rule 4 of 22/12/2026): the wrong order, amount, method or day.
 * Only the owner, with a reason; nothing is edited in place. The owner then
 * records the right payment as usual («Оплата получена», or matches the Pix
 * again), and the journal keeps both.
 *
 * - **Typed by the owner** (cash, card, transfer): the payment turns
 *   `reversed` (when, who, why), its income row is removed from the books
 *   (`deleted_at`; the row stays for the journal). It then counts for nothing.
 * - **A Pix matched from the inbox** (B-25c): the money did arrive, so the
 *   payment is not cancelled. It goes back to «Pix без заказа»: no order on
 *   the payment or its income row, the inbox row open again.
 * - **A Pix booked from its own QR** (by txid): amount, day and order are the
 *   bank's. Refused (`BANK_PIX`); money given back is a refund (S1b).
 * - **An order marked paid by hand** (B-42e), now or before its money was
 *   complete: refused for now (`OVERRIDE_ORDER`). Its mark, top-ups and the
 *   commission base need the refund's share rules, which come with S1b.
 * - A payment with refunds: refused (`HAS_REFUNDS`; the database refuses it
 *   too).
 *
 * The order's state is computed again from its confirmed payments: an order
 * in `job_scheduled` keeps it (the money was an advance), others become
 * `awaiting_payment`, `partially_paid` or stay `paid`. An order that waits for
 * its money has its active Pix QR withdrawn at the bank first (it shows the
 * old amount due); `PIX_PAID` / `PIX_UNAVAILABLE` refuse the cancel. An order
 * that is no longer paid loses its `paid_at` and what followed it: unpaid
 * installer pay is removed from its payout, unpaid partner commission is
 * cancelled with the payment (`dropOrderCommissions`: the owner's
 * corrections of an accrual already paid stay), the margin snapshot is
 * removed. Pay and commission already paid stay as they were and are
 * returned as overpayments (journalled now; the owner's decision on them
 * comes with S1c). When the order is paid again, `onOrderPaid` accrues
 * afresh and never twice what was paid, and the partner's new accrual keeps
 * the partner and rate of the one cancelled when the money's day is the same.
 *
 * One transaction inside the caller's `withAudit`, a journal entry for every
 * write (invariant 7). The person is checked again (the active owner); the
 * writes run as the server (`system` row scope), as for a payment recorded
 * by hand. Locks: a Pix's EndToEndId (the booking's lock), then the order,
 * then the payment (the order of every money write), then payouts and
 * commissions (the order of the accrual and of a partner payout). The screen
 * sends the payment's amount it showed; another figure or a payment no longer
 * confirmed is `STALE`.
 */
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { assertOwner, LedgerError } from "@/server/finance/ledger";
import { dropOrderCommissions, type DroppedCommissions } from "@/server/partners/commissions";
import { dropOrderPay, type DroppedPay } from "@/server/payouts/accrual";
import { orderNumber } from "@/server/repositories/db/shared";
import { closeActiveCharge, ManualPaymentError, METHOD_RU } from "./manual";
import type { PixProvider } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const REVERSAL_REASON_MIN = 5;
export const REVERSAL_REASON_MAX = 300;

export type ReversalErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID"
  | "STALE"
  | "NOT_MATCHED"
  | "BANK_PIX"
  | "HAS_REFUNDS"
  | "OVERRIDE_ORDER"
  | "NOT_REVERSIBLE"
  | "PIX_PAID"
  | "PIX_UNAVAILABLE";

/** The payment cannot be cancelled as asked; nothing was written. */
export class ReversalError extends Error {
  readonly code: ReversalErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: ReversalErrorCode, message: string) {
    super(message);
    this.name = "ReversalError";
    this.code = code;
  }
}

export interface ReversalRequest {
  paymentId: string;
  reason: string;
  /** The payment's amount the screen showed, in centavos. */
  expectedAmountCents: number;
}

export interface ReversedPayment {
  paymentId: string;
  orderNumber: string;
  /** `reversed`: a payment typed by the owner; `unmatched`: a Pix back in the inbox. */
  outcome: "reversed" | "unmatched";
  orderStatus: "job_scheduled" | "awaiting_payment" | "partially_paid" | "paid";
  confirmedCents: number;
  /** Still due after the cancel. */
  dueCents: number;
  /** The active Pix QR that was withdrawn at the bank (it showed the old amount due), if there was one. */
  closedChargeTxid: string | null;
  /** The order was paid and is no longer: what was undone. */
  unpaid: { pay: DroppedPay; commissions: DroppedCommissions; marginRemoved: boolean } | null;
}

/** Orders whose payments may be cancelled: the ones that take money, and paid ones. */
const REVERSIBLE = ["job_scheduled", "awaiting_payment", "partially_paid", "paid"] as const;
type Reversible = (typeof REVERSIBLE)[number];

const STATUS_RU: Record<Reversible, string> = {
  job_scheduled: "монтаж запланирован",
  awaiting_payment: "ждёт оплату",
  partially_paid: "оплачен частично",
  paid: "оплачен",
};

/** The reason as stored: spaces folded, trimmed. */
export const normalizeReversalReason = (reason: string) => reason.replace(/\s+/g, " ").trim();

/** Cancels the payment inside the caller's `withAudit` transaction. */
export async function reversePayment(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  actorId: string,
  request: ReversalRequest,
  now: Date = new Date(),
): Promise<ReversedPayment> {
  try {
    await assertOwner(tx, actorId);
  } catch (error) {
    if (error instanceof LedgerError) throw new ReversalError("FORBIDDEN", error.message);
    throw error;
  }
  // The person is checked; the writes (payouts, commissions, margins) are the server's.
  await setRowScope(tx, systemScope);
  if (!UUID.test(request.paymentId)) throw new ReversalError("NOT_FOUND", "No such payment");
  const reason = normalizeReversalReason(request.reason);
  if (reason.length < REVERSAL_REASON_MIN || reason.length > REVERSAL_REASON_MAX)
    throw new ReversalError(
      "INVALID",
      `The reason takes ${REVERSAL_REASON_MIN}–${REVERSAL_REASON_MAX} characters`,
    );

  const [found] = await tx
    .select({ orderId: schema.payments.orderId, e2eId: schema.payments.e2eId })
    .from(schema.payments)
    .where(eq(schema.payments.id, request.paymentId));
  if (!found) throw new ReversalError("NOT_FOUND", "No such payment");
  // A Pix: the booking's lock on its EndToEndId first, so a late webhook or reconcile of it waits.
  if (found.e2eId)
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pix:${found.e2eId}`}, 0))`);
  if (!found.orderId) throw new ReversalError("NOT_MATCHED", "This Pix belongs to no order");

  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      finalAmountCents: schema.orders.finalAmountCents,
      paidAt: schema.orders.paidAt,
      paidOverrideBy: schema.orders.paidOverrideBy,
    })
    .from(schema.orders)
    .where(eq(schema.orders.id, found.orderId))
    .for("update");
  if (!order) throw new ReversalError("NOT_FOUND", "No such order");
  const label = orderNumber(order.number);

  const [payment] = await tx
    .select()
    .from(schema.payments)
    .where(eq(schema.payments.id, request.paymentId))
    .for("update");
  const cents = Number(payment.amountCents);
  if (payment.orderId !== order.id || payment.status !== "confirmed" || cents !== request.expectedAmountCents)
    throw new ReversalError("STALE", `Payment ${payment.id} changed since the page was loaded`);
  if (!(REVERSIBLE as readonly string[]).includes(order.status) || order.finalAmountCents === null)
    throw new ReversalError("NOT_REVERSIBLE", `Order ${label} is ${order.status}`);
  const status = order.status as Reversible;

  const [refunded] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.paymentRefunds)
    .where(and(eq(schema.paymentRefunds.paymentId, payment.id), isNull(schema.paymentRefunds.reversedAt)));
  if (refunded.n > 0) throw new ReversalError("HAS_REFUNDS", "Cancel the payment's refunds first");

  // A Pix is the bank's record: only one the owner matched from the inbox can go back there.
  let inbox: typeof schema.unmatchedPayments.$inferSelect | undefined;
  if (payment.method === "pix") {
    if (payment.pixChargeId)
      throw new ReversalError("BANK_PIX", "A Pix booked from its own QR is the bank's record");
    [inbox] = await tx
      .select()
      .from(schema.unmatchedPayments)
      .where(eq(schema.unmatchedPayments.paymentId, payment.id))
      .for("update");
    if (!inbox?.resolvedAt) throw new ReversalError("BANK_PIX", "This Pix was not matched from the inbox");
  }

  if (order.paidOverrideBy || (await hadOverride(tx, order.id)))
    throw new ReversalError(
      "OVERRIDE_ORDER",
      `Order ${label} was marked paid by hand; cancelling its payments comes with refunds`,
    );

  // An order that waits for its money: its active Pix QR shows the old amount due, so it is
  // withdrawn at the bank first, as for a payment recorded by hand. If the client paid it
  // meanwhile, or the bank cannot confirm, nothing is written.
  let closedChargeTxid: string | null = null;
  if (status === "awaiting_payment" || status === "partially_paid")
    try {
      closedChargeTxid = await closeActiveCharge(
        tx,
        audit,
        provider,
        order,
        now,
        "сумма к оплате изменилась: запись оплаты отменена",
      );
    } catch (error) {
      if (
        error instanceof ManualPaymentError &&
        (error.code === "PIX_PAID" || error.code === "PIX_UNAVAILABLE")
      )
        throw new ReversalError(error.code, error.message);
      throw error;
    }

  const [entry] = await tx
    .select()
    .from(schema.ledgerEntries)
    .where(and(eq(schema.ledgerEntries.paymentId, payment.id), isNull(schema.ledgerEntries.deletedAt)))
    .for("update");

  const how = payment.method === "pix" ? "Pix" : METHOD_RU[payment.method];
  if (inbox) {
    // Refunds the owner cancelled still name the order; they follow their Pix to the inbox
    // (live ones refused the cancel above).
    const moved = await tx
      .update(schema.paymentRefunds)
      .set({ orderId: null })
      .where(
        and(eq(schema.paymentRefunds.paymentId, payment.id), isNotNull(schema.paymentRefunds.reversedAt)),
      )
      .returning({ id: schema.paymentRefunds.id, amountCents: schema.paymentRefunds.amountCents });
    for (const refund of moved)
      audit.record({
        section: "finance",
        action: "update",
        entityType: "payment_refund",
        entityId: refund.id,
        summaryRu: `Отменённый возврат ${formatMoney(Number(refund.amountCents))} по Pix снят с заказа ${label} вместе с Pix: ${reason}`,
        diff: { before: { orderId: order.id }, after: { orderId: null, paymentId: payment.id } },
      });
    await tx
      .update(schema.payments)
      .set({ orderId: null, updatedAt: now })
      .where(eq(schema.payments.id, payment.id));
    await tx
      .update(schema.unmatchedPayments)
      .set({ resolvedBy: null, resolvedAt: null, resolutionNote: null, updatedAt: now })
      .where(eq(schema.unmatchedPayments.id, inbox.id));
    audit.record({
      section: "finance",
      action: "update",
      entityType: "payment",
      entityId: payment.id,
      summaryRu: `Pix ${formatMoney(cents)} снят с заказа ${label} и возвращён в «Pix без заказа»: ${reason}`,
      diff: {
        before: { orderId: order.id },
        after: { orderId: null, e2eId: payment.e2eId, amountCents: cents, reason },
      },
    });
    audit.record({
      section: "finance",
      action: "update",
      entityType: "unmatched_payment",
      entityId: inbox.id,
      summaryRu: `Pix без заказа открыт снова: снят с заказа ${label}`,
      diff: {
        before: {
          resolvedAt: inbox.resolvedAt?.toISOString() ?? null,
          resolvedBy: inbox.resolvedBy,
          resolutionNote: inbox.resolutionNote,
        },
        after: { resolvedAt: null, resolvedBy: null, resolutionNote: null, reason },
      },
    });
    if (entry) {
      const payer = payment.payerNameMasked ? ` · ${payment.payerNameMasked}` : "";
      const description = `Pix без заказа${payer}`;
      await tx
        .update(schema.ledgerEntries)
        .set({ orderId: null, cityId: null, description, updatedAt: now })
        .where(eq(schema.ledgerEntries.id, entry.id));
      audit.record({
        section: "finance",
        action: "update",
        entityType: "ledger_entry",
        entityId: entry.id,
        summaryRu: `Доход ${formatMoney(cents)} снят с заказа ${label}: ${description}`,
        diff: {
          before: { orderId: entry.orderId, cityId: entry.cityId, description: entry.description },
          after: { orderId: null, cityId: null, description },
        },
      });
    }
  } else {
    await tx
      .update(schema.payments)
      .set({
        status: "reversed",
        reversedAt: now,
        reversedBy: actorId,
        reversalReason: reason,
        updatedAt: now,
      })
      .where(eq(schema.payments.id, payment.id));
    audit.record({
      section: "finance",
      action: "update",
      entityType: "payment",
      entityId: payment.id,
      summaryRu: `Запись оплаты по заказу ${label} отменена (${how} ${formatMoney(cents)}): ${reason}`,
      diff: {
        before: { status: "confirmed" },
        after: {
          status: "reversed",
          reason,
          method: payment.method,
          amountCents: cents,
          paidAt: payment.paidAt.toISOString(),
          orderId: order.id,
        },
      },
    });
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
        summaryRu: `Доход ${formatMoney(cents)} убран из книги: запись оплаты по заказу ${label} отменена`,
        diff: {
          before: {
            type: entry.type,
            category: entry.category,
            amountCents: Number(entry.amountCents),
            date: entry.date,
            method: entry.method,
            paymentId: payment.id,
            orderId: order.id,
          },
          after: { deletedAt: now.toISOString(), reason },
        },
      });
    }
  }

  const [sums] = await tx
    .select({ confirmed: sql<string>`coalesce(sum(${schema.payments.amountCents}), 0)` })
    .from(schema.payments)
    .where(and(eq(schema.payments.orderId, order.id), eq(schema.payments.status, "confirmed")));
  const confirmedCents = Number(sums.confirmed);
  const dueCents = order.finalAmountCents - confirmedCents;
  const orderStatus: Reversible =
    status === "job_scheduled"
      ? "job_scheduled"
      : dueCents <= 0
        ? "paid"
        : confirmedCents > 0
          ? "partially_paid"
          : "awaiting_payment";
  const whyRu = `запись оплаты ${formatMoney(cents)} отменена (${reason})`;

  let unpaid: ReversedPayment["unpaid"] = null;
  if (orderStatus !== status) {
    await tx
      .update(schema.orders)
      .set({ status: orderStatus, paidAt: orderStatus === "paid" ? order.paidAt : null, updatedAt: now })
      .where(eq(schema.orders.id, order.id));
    audit.record({
      section: "orders",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: `Заказ ${label}: ${STATUS_RU[status]} → ${STATUS_RU[orderStatus]}, получено ${formatMoney(confirmedCents)} из ${formatMoney(order.finalAmountCents)} (${whyRu})`,
      diff: {
        before: { status, paidAt: order.paidAt?.toISOString() ?? null },
        after: {
          status: orderStatus,
          paidAt: null,
          confirmedCents,
          finalAmountCents: order.finalAmountCents,
        },
      },
    });
  }
  if (status === "paid" && orderStatus !== "paid") {
    const pay = await dropOrderPay(tx, audit, order, whyRu);
    const commissions = await dropOrderCommissions(tx, audit, order, payment.id, whyRu, now);
    const marginRemoved = await dropOrderMargin(tx, audit, order, whyRu);
    unpaid = { pay, commissions, marginRemoved };
    // What was already paid out stays; the owner decides on it (S1c). Said once, on the order.
    const over = [
      ...pay.paid.map((p) => `${p.name} ${formatMoney(p.amountCents)}`),
      ...(commissions.paidCents > 0
        ? [`партнёр «${commissions.partnerName}» ${formatMoney(commissions.paidCents)}`]
        : []),
    ];
    if (over.length > 0)
      audit.record({
        section: "finance",
        action: "update",
        entityType: "order",
        entityId: order.id,
        summaryRu: `Заказ ${label} больше не оплачен, но уже выплачено по нему: ${over.join(", ")}. Переплата ждёт решения владельца`,
        diff: {
          after: {
            overpaidPay: pay.paid.map((p) => ({
              userId: p.userId,
              payoutId: p.payoutId,
              amountCents: p.amountCents,
            })),
            overpaidCommissionCents: commissions.paidCents,
          },
        },
      });
  }

  return {
    paymentId: payment.id,
    orderNumber: label,
    outcome: inbox ? "unmatched" : "reversed",
    orderStatus,
    confirmedCents,
    dueCents,
    closedChargeTxid,
    unpaid,
  };
}

/**
 * Whether the owner's «оплачено вручную» mark was ever cleared on the order
 * (B-42e: the money came in full later). Such an order's payments wait for
 * S1b, like an order that still carries the mark.
 */
async function hadOverride(tx: DbExecutor, orderId: string): Promise<boolean> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.auditEvents)
    .where(
      and(
        eq(schema.auditEvents.entityType, "order"),
        eq(schema.auditEvents.entityId, orderId),
        sql`${schema.auditEvents.diff} -> 'before' ->> 'paidOverrideBy' is not null`,
        sql`${schema.auditEvents.diff} -> 'after' ? 'paidOverrideBy'`,
        sql`${schema.auditEvents.diff} -> 'after' ->> 'paidOverrideBy' is null`,
      ),
    );
  return row.n > 0;
}

/** An order that is no longer paid has no margin: its snapshot row goes, journalled with its figures. */
async function dropOrderMargin(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  whyRu: string,
): Promise<boolean> {
  const [margin] = await tx
    .delete(schema.orderMargins)
    .where(eq(schema.orderMargins.orderId, order.id))
    .returning();
  if (!margin) return false;
  audit.record({
    section: "finance",
    action: "delete",
    entityType: "order_margin",
    entityId: order.id,
    summaryRu: `Маржа заказа ${orderNumber(order.number)} убрана: заказ больше не оплачен (${whyRu})`,
    diff: {
      before: {
        revenueCents: Number(margin.revenueCents),
        marginCents: Number(margin.marginCents),
        marginBp: margin.marginBp,
        paidAt: margin.paidAt.toISOString(),
      },
      after: null,
    },
  });
  return true;
}
