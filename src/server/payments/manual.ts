/**
 * Money an order received outside Pix (B-27c, docs/BACKEND.md §4.4 "Payment
 * recorded by the owner"): cash, card on the terminal or a bank transfer,
 * recorded by the owner, as an advance before the work or as the payment
 * itself. The form's rules are shared with the screen in
 * `src/features/finance/manual-payment.ts`.
 *
 * One transaction, inside the caller's `withAudit`; a journal entry for every
 * write (invariant 7). The person is checked again (the active owner); the
 * writes then run as the server (`system` row scope), like the Pix booking,
 * because the payout accrual and the margin snapshot write tables only the
 * server writes.
 *
 * - The order row is locked first, then its active Pix charge: the same lock
 *   order as Finish, the charge service and the Pix booking (B-21a, B-23,
 *   B-24), so they never deadlock.
 * - The screen sends what it showed as still due; a different figure (a Pix
 *   booked meanwhile, a second tap, another device) is refused as `STALE`, so
 *   money is never counted twice. The amount may not exceed what is due.
 * - An order that waits for its money and has an active Pix QR: the QR is
 *   withdrawn at the bank first (`cancelCharge`), so the client cannot pay the
 *   old amount again, and our charge row is closed. If the bank says the QR
 *   was paid meanwhile, nothing is written (`PIX_PAID`: the Pix booking takes
 *   it). If the bank cannot confirm the withdrawal, nothing is written
 *   (`PIX_UNAVAILABLE`): a payable QR must never stand next to a payment
 *   that already covers it. A further amount due gets a new QR at the next
 *   Finish of the order's job, as before.
 * - A `payments` row (`method` cash / card / transfer, `recorded_by`, no
 *   txid or EndToEndId), its income row in the ledger (category `services`,
 *   linked to the payment, so it is locked on the Операции tab like a Pix),
 *   and the order's state from its confirmed payments (invariant 2): an order
 *   still `job_scheduled` keeps its state (the money is an advance; Finish
 *   moves the order by it), `awaiting_payment` / `partially_paid` become
 *   `partially_paid` or `paid`. An order that turns paid runs `onOrderPaid`
 *   (payout accrual, margin snapshot) in the same transaction.
 * - An order the owner marked paid by hand with money missing (B-42e) takes
 *   the rest the same way: it stays `paid` with its `paid_at`, `onOrderPaid`
 *   is not run again, the partner's commission is topped up and the mark is
 *   cleared once the money is complete (`afterLateMoney`, `./late-money.ts`).
 */
import { and, eq, max, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import {
  parseManualPayment,
  type ManualPaymentDraft,
  type ManualPaymentErrors,
} from "@/features/finance/manual-payment";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { assertOwner, LedgerError } from "@/server/finance/ledger";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import { PixError } from "./errors";
import { afterLateMoney, takesLateMoney, type LateMoneyResult } from "./late-money";
import { onOrderPaid, type OrderPaidResult } from "./order-paid";
import type { PixProvider } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ManualPaymentErrorCode =
  "FORBIDDEN" | "NOT_FOUND" | "INVALID" | "NOT_PAYABLE" | "STALE" | "PIX_PAID" | "PIX_UNAVAILABLE";

/** The payment cannot be recorded as asked; nothing was written. */
export class ManualPaymentError extends Error {
  readonly code: ManualPaymentErrorCode;
  readonly errors: ManualPaymentErrors;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: ManualPaymentErrorCode, message: string, errors: ManualPaymentErrors = {}) {
    super(message);
    this.name = "ManualPaymentError";
    this.code = code;
    this.errors = errors;
  }
}

export interface ManualPaymentRequest {
  orderId: string;
  draft: ManualPaymentDraft;
  /** What the screen showed as still due, in centavos. */
  expectedDueCents: number;
}

export interface RecordedManualPayment {
  paymentId: string;
  orderNumber: string;
  orderStatus: "job_scheduled" | "partially_paid" | "paid";
  confirmedCents: number;
  /** Still due after this payment. */
  dueCents: number;
  /** The active Pix QR that was withdrawn, if there was one. */
  closedChargeTxid: string | null;
  paid: OrderPaidResult | null;
  /** An order marked paid by hand taking the rest (B-42e): its top-up and whether the mark was cleared. */
  late: LateMoneyResult | null;
}

/** Orders that may take money: accepted and not yet paid in full. */
const PAYABLE = ["job_scheduled", "awaiting_payment", "partially_paid"] as const;

export const METHOD_RU = { cash: "наличные", card: "карта", transfer: "перевод" } as const;

/** Where a manual payment came from, in `payments.raw_ref`. */
export const MANUAL_RAW_REF = "manual";

/** The payment's instant: now for today, else midday of that São Paulo day. */
const paidAtOf = (date: string, now: Date) =>
  date === localDate(now) ? now : new Date(`${date}T12:00:00-03:00`);

/**
 * Withdraws the order's active Pix QR at the bank and closes our row. Throws
 * `PIX_PAID` when the bank says it was paid, `PIX_UNAVAILABLE` when the bank
 * cannot confirm it is no longer payable. Also used by the owner's manual paid
 * mark (B-14, `src/server/orders/moves.ts`); `whyRu` ends the journal line.
 */
export async function closeActiveCharge(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  order: { id: string; number: number },
  now: Date,
  whyRu = "заказ оплачен другим способом",
): Promise<string | null> {
  const [charge] = await tx
    .select()
    .from(schema.pixCharges)
    .where(and(eq(schema.pixCharges.orderId, order.id), eq(schema.pixCharges.status, "active")))
    .for("update");
  if (!charge) return null;

  let closedAs: "cancelled" | "expired";
  try {
    const bank = await provider.cancelCharge(charge.txid);
    if (bank.state === "paid")
      throw new ManualPaymentError("PIX_PAID", "The client paid this order's Pix QR meanwhile");
    if (bank.state === "active")
      throw new ManualPaymentError("PIX_UNAVAILABLE", "The bank still shows the Pix QR as payable");
    closedAs = bank.state;
  } catch (error) {
    if (error instanceof ManualPaymentError) throw error;
    if (!(error instanceof PixError)) throw error;
    // Unknown to the bank: nobody can pay it. The mock forgets on a restart; on the real
    // bank only a charge that has run out may be unknown, else we cannot be sure.
    const ranOut = charge.expiresAt.getTime() <= now.getTime();
    if (error.code === "CHARGE_NOT_FOUND" && (provider.name === "mock" || ranOut))
      closedAs = ranOut ? "expired" : "cancelled";
    else
      throw new ManualPaymentError("PIX_UNAVAILABLE", `The bank did not withdraw the Pix QR (${error.code})`);
  }

  await tx
    .update(schema.pixCharges)
    .set({ status: closedAs, updatedAt: now })
    .where(eq(schema.pixCharges.id, charge.id));
  audit.record({
    section: "finance",
    action: "update",
    entityType: "pix_charge",
    entityId: charge.id,
    summaryRu: `Pix QR заказа ${orderNumber(order.number)} на ${formatMoney(charge.amountCents)} снят: ${whyRu}`,
    diff: {
      before: { status: "active" },
      after: {
        status: closedAs,
        txid: charge.txid,
        amountCents: charge.amountCents,
        provider: provider.name,
      },
    },
  });
  return charge.txid;
}

/** Records the payment inside the caller's `withAudit` transaction. */
export async function recordManualPayment(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  actorId: string,
  request: ManualPaymentRequest,
  now: Date = new Date(),
): Promise<RecordedManualPayment> {
  try {
    await assertOwner(tx, actorId);
  } catch (error) {
    if (error instanceof LedgerError) throw new ManualPaymentError("FORBIDDEN", error.message);
    throw error;
  }
  // The person is checked; the writes (payouts, margins) are the server's.
  await setRowScope(tx, systemScope);
  if (!UUID.test(request.orderId)) throw new ManualPaymentError("NOT_FOUND", "No such order");

  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      cityId: schema.orders.cityId,
      status: schema.orders.status,
      finalAmountCents: schema.orders.finalAmountCents,
      paidAt: schema.orders.paidAt,
      paidOverrideBy: schema.orders.paidOverrideBy,
      paidOverrideReason: schema.orders.paidOverrideReason,
    })
    .from(schema.orders)
    .where(eq(schema.orders.id, request.orderId))
    .for("update");
  if (!order) throw new ManualPaymentError("NOT_FOUND", "No such order");
  const label = orderNumber(order.number);

  const confirmedOf = async () => {
    const [sums] = await tx
      .select({
        confirmed: sql<string>`coalesce(sum(${schema.payments.amountCents}), 0)`,
        lastAt: max(schema.payments.paidAt),
      })
      .from(schema.payments)
      .where(and(eq(schema.payments.orderId, order.id), eq(schema.payments.status, "confirmed")));
    return { confirmed: Number(sums.confirmed), lastAt: sums.lastAt };
  };
  const before = (await confirmedOf()).confirmed;
  // A paid order takes money only when the owner marked it paid by hand with money missing (B-42e).
  const late = takesLateMoney(order, before);
  if ((!late && !(PAYABLE as readonly string[]).includes(order.status)) || order.finalAmountCents === null)
    throw new ManualPaymentError("NOT_PAYABLE", `Order ${label} takes no payment in status ${order.status}`);
  const dueBefore = order.finalAmountCents - before;
  if (dueBefore !== request.expectedDueCents)
    throw new ManualPaymentError(
      "STALE",
      `Order ${label} owes ${dueBefore}, not ${request.expectedDueCents}`,
    );

  const parsed = parseManualPayment(request.draft, localDate(now), dueBefore);
  if (!parsed.ok) throw new ManualPaymentError("INVALID", "The form does not parse", parsed.errors);
  const { method, cents, date, note } = parsed.value;

  const closedChargeTxid =
    order.status === "job_scheduled" ? null : await closeActiveCharge(tx, audit, provider, order, now);

  const paidAt = paidAtOf(date, now);
  const [payment] = await tx
    .insert(schema.payments)
    .values({
      orderId: order.id,
      method,
      amountCents: cents,
      status: "confirmed",
      paidAt,
      recordedBy: actorId,
      rawRef: MANUAL_RAW_REF,
    })
    .returning({ id: schema.payments.id });

  const after = await confirmedOf();
  const dueCents = order.finalAmountCents - after.confirmed;
  const orderStatus =
    order.status === "job_scheduled"
      ? "job_scheduled"
      : late || dueCents <= 0
        ? ("paid" as const)
        : ("partially_paid" as const);
  const orderPaidAt = orderStatus === "paid" ? (after.lastAt ?? paidAt) : null;
  if (orderStatus !== order.status)
    await tx
      .update(schema.orders)
      .set({ status: orderStatus, paidAt: orderPaidAt, updatedAt: now })
      .where(eq(schema.orders.id, order.id));

  audit.record({
    section: "finance",
    action: "payment_received",
    entityType: "payment",
    entityId: payment.id,
    summaryRu: `${order.status === "job_scheduled" ? "Аванс" : late ? "Доплата" : "Оплата"} по заказу ${label}: ${METHOD_RU[method]} ${formatMoney(cents)}, записал владелец`,
    diff: {
      after: {
        method,
        amountCents: cents,
        date,
        paidAt: paidAt.toISOString(),
        orderId: order.id,
        note,
        confirmedCents: after.confirmed,
        dueCents,
        closedChargeTxid,
      },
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

  const description = `Оплата заказа ${label} · ${METHOD_RU[method]}`;
  const income = {
    type: "income" as const,
    category: "services" as const,
    amountCents: cents,
    date,
    method,
    description,
    orderId: order.id,
    paymentId: payment.id,
    cityId: order.cityId,
  };
  const [entry] = await tx
    .insert(schema.ledgerEntries)
    .values(income)
    .returning({ id: schema.ledgerEntries.id });
  audit.record({
    section: "finance",
    action: "create",
    entityType: "ledger_entry",
    entityId: entry.id,
    summaryRu: `Доход ${formatMoney(cents)}: ${description}`,
    diff: { after: income },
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
    orderNumber: label,
    orderStatus,
    confirmedCents: after.confirmed,
    dueCents,
    closedChargeTxid,
    paid,
    late: lateResult,
  };
}
