/**
 * Matching a Pix from the unmatched inbox to an order (B-25c, docs/BACKEND.md
 * §4.4 "Unmatched Pix", A-24b): the owner says which order a Pix that named no
 * charge (or an unknown or closed one) belongs to, in Finance → «Pix без заказа».
 *
 * The money is already income: the Pix booking (B-24a) wrote its `payments`
 * row and its income row in the ledger when it arrived. Matching never adds
 * money, it links what is there:
 *
 * - the same `payments` row gets the order (its EndToEndId, amount and time
 *   stay the bank's);
 * - the same income row (same id, amount, date and method) gets the order,
 *   its city and the description «Оплата заказа #0142 · Pix», so totals, cash
 *   and P&L never count the money twice;
 * - the inbox row is resolved (who, when);
 * - the order's state follows its confirmed payments (invariant 2), as for a
 *   payment recorded by hand (B-27c): an order still `job_scheduled` keeps its
 *   state (the money is an advance), `awaiting_payment` / `partially_paid`
 *   become `partially_paid` or `paid`, and an order that turns paid runs
 *   `onOrderPaid` (payout accrual, margin snapshot) in the same transaction;
 * - an active Pix QR of an order that waits for its money is withdrawn at the
 *   bank first, as for a payment recorded by hand, so the client cannot pay
 *   the old amount again;
 * - an order the owner marked paid by hand with money missing (B-42e) takes
 *   the rest too: it stays `paid`, `onOrderPaid` is not run again, the
 *   partner's commission is topped up and the mark is cleared once the money
 *   is complete (`afterLateMoney`, `./late-money.ts`).
 *
 * One transaction inside the caller's `withAudit`, a journal entry for every
 * write (invariant 7). The person is checked again (the active owner); the
 * writes run as the server (`system` row scope). Locks: the Pix's EndToEndId
 * (the same transaction lock as the booking, so a late webhook or reconcile of
 * this Pix waits), then the order, then its charge (the order of Finish and
 * the booking), then the inbox row. The screen sends what it showed as still
 * due; another figure is refused as `STALE`. A Pix larger than what the order
 * still owes is refused (`TOO_MUCH`): an overpayment is the owner's decision,
 * not a click.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { orderHasClient } from "@/server/clients/live";
import { assertOwner, LedgerError } from "@/server/finance/ledger";
import { orderNumber } from "@/server/repositories/db/shared";
import { closeActiveCharge, ManualPaymentError } from "./manual";
import { afterLateMoney, takesLateMoney, type LateMoneyResult } from "./late-money";
import { onOrderPaid, type OrderPaidResult } from "./order-paid";
import { receivedOf } from "./received";
import type { PixProvider } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PixMatchErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "ALREADY_MATCHED"
  | "NOT_PAYABLE"
  | "STALE"
  | "TOO_MUCH"
  | "PIX_PAID"
  | "PIX_UNAVAILABLE"
  | "REFUNDED";

/** The Pix cannot be matched as asked; nothing was written. */
export class PixMatchError extends Error {
  readonly code: PixMatchErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: PixMatchErrorCode, message: string) {
    super(message);
    this.name = "PixMatchError";
    this.code = code;
  }
}

export interface PixMatchRequest {
  /** `unmatched_payments.id`. */
  unmatchedId: string;
  orderId: string;
  /** What the screen showed the order still owes, in centavos. */
  expectedDueCents: number;
}

export interface MatchedPix {
  paymentId: string;
  ledgerEntryId: string;
  orderNumber: string;
  amountCents: number;
  orderStatus: "job_scheduled" | "partially_paid" | "paid";
  confirmedCents: number;
  /** Still due after this Pix. */
  dueCents: number;
  /** The active Pix QR that was withdrawn, if there was one. */
  closedChargeTxid: string | null;
  paid: OrderPaidResult | null;
  /** An order marked paid by hand taking the rest (B-42e): its top-up and whether the mark was cleared. */
  late: LateMoneyResult | null;
}

/** Orders that may take money: accepted and not yet paid in full (as for a payment recorded by hand). */
const PAYABLE = ["job_scheduled", "awaiting_payment", "partially_paid"] as const;

/** Matches the Pix inside the caller's `withAudit` transaction. */
export async function matchUnmatchedPix(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  actorId: string,
  request: PixMatchRequest,
  now: Date = new Date(),
): Promise<MatchedPix> {
  try {
    await assertOwner(tx, actorId);
  } catch (error) {
    if (error instanceof LedgerError) throw new PixMatchError("FORBIDDEN", error.message);
    throw error;
  }
  // The person is checked; the writes (payouts, margins) are the server's.
  await setRowScope(tx, systemScope);
  if (!UUID.test(request.unmatchedId) || !UUID.test(request.orderId))
    throw new PixMatchError("NOT_FOUND", "No such Pix or order");

  // The Pix first, to take the booking's lock on its EndToEndId before anything else.
  const [found] = await tx
    .select({ e2eId: schema.payments.e2eId })
    .from(schema.unmatchedPayments)
    .innerJoin(schema.payments, eq(schema.payments.id, schema.unmatchedPayments.paymentId))
    .where(eq(schema.unmatchedPayments.id, request.unmatchedId));
  if (!found) throw new PixMatchError("NOT_FOUND", "No such Pix in the inbox");
  if (found.e2eId)
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pix:${found.e2eId}`}, 0))`);

  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      cityId: schema.orders.cityId,
      status: schema.orders.status,
      finalAmountCents: schema.orders.finalAmountCents,
      deletedAt: schema.orders.deletedAt,
      paidAt: schema.orders.paidAt,
      paidOverrideBy: schema.orders.paidOverrideBy,
      paidOverrideReason: schema.orders.paidOverrideReason,
    })
    .from(schema.orders)
    .where(eq(schema.orders.id, request.orderId))
    .for("update");
  if (!order || order.deletedAt) throw new PixMatchError("NOT_FOUND", "No such order");
  const label = orderNumber(order.number);
  // Received money (confirmed payments less their refunds, invariant 2).
  const confirmedOf = async () => {
    const money = await receivedOf(tx, order.id);
    return { confirmed: money.receivedCents, lastAt: money.lastPaidAt };
  };
  // A paid order takes money only when the owner marked it paid by hand with money missing (B-42e).
  const late = takesLateMoney(order, (await confirmedOf()).confirmed);
  if ((!late && !(PAYABLE as readonly string[]).includes(order.status)) || order.finalAmountCents === null)
    throw new PixMatchError("NOT_PAYABLE", `Order ${label} takes no payment in status ${order.status}`);
  // Its active charge next, before the inbox, payment and ledger rows: the order of Finish, the
  // booking and a payment recorded by hand (order, then charge). `closeActiveCharge` below asks
  // the bank only after every check has passed, and finds this lock already held.
  await tx
    .select({ id: schema.pixCharges.id })
    .from(schema.pixCharges)
    .where(and(eq(schema.pixCharges.orderId, order.id), eq(schema.pixCharges.status, "active")))
    .for("update");

  const [inbox] = await tx
    .select()
    .from(schema.unmatchedPayments)
    .where(eq(schema.unmatchedPayments.id, request.unmatchedId))
    .for("update");
  if (inbox.resolvedAt) throw new PixMatchError("ALREADY_MATCHED", "This Pix is already matched");
  const [payment] = await tx
    .select()
    .from(schema.payments)
    .where(eq(schema.payments.id, inbox.paymentId))
    .for("update");
  if (payment.orderId !== null || payment.method !== "pix" || payment.status !== "confirmed")
    throw new PixMatchError("ALREADY_MATCHED", "This Pix already belongs to an order");
  // A Pix partly sent back (S1): matching by its net amount, with its refunds taking the order,
  // comes with S1b-2b. Until then it stays in the inbox rather than paying an order in full.
  const [refunded] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.paymentRefunds)
    .where(and(eq(schema.paymentRefunds.paymentId, payment.id), isNull(schema.paymentRefunds.reversedAt)));
  if (refunded.n > 0)
    throw new PixMatchError("REFUNDED", "This Pix was partly sent back; it cannot be matched yet");
  const [entry] = await tx
    .select()
    .from(schema.ledgerEntries)
    .where(and(eq(schema.ledgerEntries.paymentId, payment.id), isNull(schema.ledgerEntries.deletedAt)))
    .for("update");
  if (!entry || entry.type !== "income" || entry.orderId !== null)
    throw new PixMatchError("NOT_FOUND", "This Pix has no income row to link");

  const dueBefore = order.finalAmountCents - (await confirmedOf()).confirmed;
  if (dueBefore !== request.expectedDueCents)
    throw new PixMatchError("STALE", `Order ${label} owes ${dueBefore}, not ${request.expectedDueCents}`);
  const cents = Number(payment.amountCents);
  if (cents > dueBefore)
    throw new PixMatchError(
      "TOO_MUCH",
      `The Pix of ${cents} is more than order ${label} owes (${dueBefore})`,
    );

  let closedChargeTxid: string | null = null;
  if (order.status !== "job_scheduled")
    try {
      closedChargeTxid = await closeActiveCharge(
        tx,
        audit,
        provider,
        order,
        now,
        "заказ оплачен Pix без ссылки на счёт",
      );
    } catch (error) {
      if (
        error instanceof ManualPaymentError &&
        (error.code === "PIX_PAID" || error.code === "PIX_UNAVAILABLE")
      )
        throw new PixMatchError(error.code, error.message);
      throw error;
    }

  // The money of an erased client (LGPD) is booked as any other, without the payer's name.
  const hasClient = await orderHasClient(tx, order.id);
  await tx
    .update(schema.payments)
    .set({ orderId: order.id, ...(hasClient ? {} : { payerNameMasked: null }), updatedAt: now })
    .where(eq(schema.payments.id, payment.id));
  await tx
    .update(schema.unmatchedPayments)
    .set({ resolvedBy: actorId, resolvedAt: now, resolutionNote: `оплата ${label}`, updatedAt: now })
    .where(eq(schema.unmatchedPayments.id, inbox.id));
  const description = `Оплата заказа ${label} · Pix`;
  await tx
    .update(schema.ledgerEntries)
    .set({ orderId: order.id, cityId: order.cityId, description, updatedAt: now })
    .where(eq(schema.ledgerEntries.id, entry.id));

  const after = await confirmedOf();
  const dueCents = order.finalAmountCents - after.confirmed;
  const orderStatus =
    order.status === "job_scheduled"
      ? ("job_scheduled" as const)
      : late || dueCents <= 0
        ? ("paid" as const)
        : ("partially_paid" as const);
  const orderPaidAt = orderStatus === "paid" ? (after.lastAt ?? payment.paidAt) : null;
  if (orderStatus !== order.status)
    await tx
      .update(schema.orders)
      .set({ status: orderStatus, paidAt: orderPaidAt, updatedAt: now })
      .where(eq(schema.orders.id, order.id));

  const payer = hasClient && payment.payerNameMasked ? ` от ${payment.payerNameMasked}` : "";
  audit.record({
    section: "finance",
    action: "update",
    entityType: "payment",
    entityId: payment.id,
    summaryRu: `Pix ${formatMoney(cents)}${payer} сопоставлен с заказом ${label}${
      order.status === "job_scheduled" ? " (аванс)" : ""
    }${late ? " (доплата)" : ""}, сопоставил владелец`,
    diff: {
      before: { orderId: null },
      after: {
        orderId: order.id,
        e2eId: payment.e2eId,
        amountCents: cents,
        confirmedCents: after.confirmed,
        dueCents,
        closedChargeTxid,
      },
    },
  });
  audit.record({
    section: "finance",
    action: "update",
    entityType: "unmatched_payment",
    entityId: inbox.id,
    summaryRu: `Pix без заказа закрыт: оплата ${label}`,
    diff: {
      before: { resolvedAt: null },
      after: {
        resolvedAt: now.toISOString(),
        resolvedBy: actorId,
        reason: inbox.reason,
        paymentId: payment.id,
      },
    },
  });
  audit.record({
    section: "finance",
    action: "update",
    entityType: "ledger_entry",
    entityId: entry.id,
    summaryRu: `Доход ${formatMoney(cents)} отнесён к заказу ${label}`,
    diff: {
      before: { orderId: null, cityId: entry.cityId, description: entry.description },
      after: { orderId: order.id, cityId: order.cityId, description },
    },
  });
  if (orderStatus !== order.status)
    audit.record({
      section: "orders",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu:
        orderStatus === "paid"
          ? `Заказ ${label} оплачен: подтверждено ${formatMoney(after.confirmed)} из ${formatMoney(order.finalAmountCents)}`
          : `Заказ ${label} оплачен частично: ${formatMoney(after.confirmed)} из ${formatMoney(order.finalAmountCents)}`,
      diff: {
        before: { status: order.status },
        after: {
          status: orderStatus,
          paidAt: orderPaidAt?.toISOString() ?? null,
          confirmedCents: after.confirmed,
          finalAmountCents: order.finalAmountCents,
        },
      },
    });

  // An order marked paid by hand already ran `onOrderPaid` at the mark: never twice.
  const paid = !late && orderStatus === "paid" ? await onOrderPaid(tx, audit, order.id, now) : null;
  const lateResult = late
    ? await afterLateMoney(
        tx,
        audit,
        { ...order, finalAmountCents: order.finalAmountCents },
        { id: payment.id, amountCents: cents },
        after.confirmed,
        now,
      )
    : null;
  return {
    paymentId: payment.id,
    ledgerEntryId: entry.id,
    orderNumber: label,
    amountCents: cents,
    orderStatus,
    confirmedCents: after.confirmed,
    dueCents,
    closedChargeTxid,
    paid,
    late: lateResult,
  };
}
