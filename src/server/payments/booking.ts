/**
 * Books one received Pix (B-24, docs/BACKEND.md §4.4 "Pix webhook", §3
 * invariants 2–4). Used by the webhook route (B-24b) and the reconcile job
 * (B-25a), always with the bank's own record of the Pix.
 *
 * One transaction, the `system` row scope, a journal entry for every write:
 *
 * - Idempotent by `e2e_id` (invariant 4). A transaction lock on the EndToEndId
 *   serialises two deliveries of the same Pix; the second finds the payment
 *   and books nothing. A repeat that carries refunds the journal has not seen
 *   yet records them (`refund_reported`); so does a first delivery that
 *   already carries refunds. The money is not touched here (the refund flow
 *   is the owner's, later).
 * - Matched by `txid` to an active charge: a `payments` row naming the charge,
 *   the charge closed (`paid`: a BCB `cob` takes one Pix), the order `paid`
 *   when its confirmed payments cover `final_amount_cents` (with `paid_at` =
 *   the last payment's bank time), `partially_paid` otherwise. An amount other
 *   than the charge's, or above the order's, is booked as received and said
 *   in the journal.
 * - Not matched (no txid, an unknown txid, a charge no longer active): the
 *   payment has no order and an `unmatched_payments` row opens it in the
 *   owner's inbox (B-25a).
 * - Every payment is income in the books (`ledger_entries`, category
 *   `services`, linked to the payment, so a later match updates that row).
 * - An order that turns paid gets its payout accrual and margin snapshot
 *   (`onOrderPaid`) in the same transaction.
 *
 * Lock order: the EndToEndId, then the order row, then the charge row, the
 * same order as Finish and the charge service (B-23), so they never deadlock.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import { withAudit } from "@/server/audit/journal";
import type { AuditContext, AuditRecorder, DbExecutor } from "@/server/audit/types";
import { orderHasClient } from "@/server/clients/live";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import { isValidE2eId, isValidTxid, MAX_CHARGE_CENTS } from "./format";
import { queueNotification } from "@/server/notifications/outbox";
import { onOrderPaid, type OrderPaidResult } from "./order-paid";
import { applyBankRefunds, bookBankRefunds, type BankRefundsBooked } from "./bank-refunds";
import { countsAsRefunded, pixRefundText } from "./pix-alert";
import { receivedOf } from "./received";
import type { PixRefund, ReceivedPix } from "./types";

/** Where the Pix record came from, kept in `payments.raw_ref` and the journal. */
export interface BookingSource {
  provider: "inter" | "mock";
  source: "webhook" | "reconcile";
}

export type UnmatchedReason = "no_txid" | "unknown_txid" | "charge_closed";

/** Refunds the bank reported that the journal had not seen (B-24a), for the owner's alert (B-47 S2). */
export interface RefundsReported {
  count: number;
  cents: number;
}

/** `DEVOLVIDO` refunds booked as money that went back (S1d), and those kept waiting as clashes. */
export interface RefundsBooked {
  count: number;
  cents: number;
  /** Booked refunds that wait for the owner's decision on the order. */
  undecided: number;
  clashes: number;
}

const bookedOf = (b: BankRefundsBooked): RefundsBooked => ({
  count: b.booked.length,
  cents: b.booked.reduce((sum, r) => sum + r.amountCents, 0),
  undecided: b.booked.filter((r) => r.orderAction === null).length,
  clashes: b.clashes,
});

const anyBooked = (b: RefundsBooked) => b.count > 0 || b.clashes > 0;

export type BookingOutcome =
  | {
      kind: "booked";
      paymentId: string;
      orderId: string;
      orderNumber: string;
      /** `awaiting_payment` only when the bank had already given the whole Pix back (rule 5). */
      orderStatus: "paid" | "partially_paid" | "awaiting_payment";
      /** Confirmed payments of the order, this one included. */
      confirmedCents: number;
      finalAmountCents: number;
      /** Set when this payment made the order paid. */
      paid: OrderPaidResult | null;
      /** Refunds the bank already reported on its first record, if any. */
      refunds?: RefundsReported;
      /** Its `DEVOLVIDO` refunds, booked (S1d), if any. */
      refundsBooked?: RefundsBooked;
    }
  | {
      kind: "unmatched";
      paymentId: string;
      reason: UnmatchedReason;
      orderNumber: string | null;
      refunds?: RefundsReported;
      refundsBooked?: RefundsBooked;
    }
  | {
      kind: "duplicate";
      paymentId: string;
      refundsReported: number;
      refundCentsReported: number;
      /** `DEVOLVIDO` refunds booked now (S1d): new ones, or ones reported before S1d booked any. */
      refundsBooked?: RefundsBooked;
      /** The order's state after them, when it changed. */
      orderStatus?: string;
    };

export type BookingErrorCode = "INVALID_PIX";

/** The Pix record cannot be booked as it is; nothing was written. */
export class BookingError extends Error {
  readonly code: BookingErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: BookingErrorCode, message: string) {
    super(message);
    this.name = "BookingError";
    this.code = code;
  }
}

function checkPix(pix: ReceivedPix): void {
  if (!isValidE2eId(pix.e2eId))
    throw new BookingError("INVALID_PIX", "EndToEndId does not match the BCB format");
  if (!Number.isSafeInteger(pix.amountCents) || pix.amountCents <= 0 || pix.amountCents > MAX_CHARGE_CENTS)
    throw new BookingError("INVALID_PIX", "Amount is not a positive number of centavos");
  if (!(pix.paidAt instanceof Date) || Number.isNaN(pix.paidAt.getTime()))
    throw new BookingError("INVALID_PIX", "Payment time is not a valid date");
}

const UNMATCHED_RU: Record<UnmatchedReason, string> = {
  no_txid: "без ссылки на счёт",
  unknown_txid: "по неизвестному счёту",
  charge_closed: "по уже закрытому счёту",
};

/**
 * A refund id and status as the journal can keep them: the journal masks
 * digits that look like a phone or a card (`maskValue`), and BCB refund ids
 * are digits, so the raw pair may not read back the same. The mark is letters
 * only (16 hex digits of SHA-256 spelled a–p), which masking leaves alone
 * (B-47 S2 review).
 */
export function refundMark(refund: { id: string; status: string }): string {
  const hex = createHash("sha256").update(`${refund.id}:${refund.status}`, "utf8").digest("hex").slice(0, 16);
  return `rf${[...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("")}`;
}

/** Refund marks (and, for entries before marks, raw id:status pairs) the journal holds for this payment. */
async function reportedRefunds(tx: DbExecutor, paymentId: string): Promise<Set<string>> {
  const rows = await tx
    .select({ diff: schema.auditEvents.diff })
    .from(schema.auditEvents)
    .where(
      and(
        eq(schema.auditEvents.entityType, "payment"),
        eq(schema.auditEvents.entityId, paymentId),
        eq(schema.auditEvents.action, "refund_reported"),
      ),
    );
  const seen = new Set<string>();
  for (const row of rows) {
    const after = (
      row.diff as {
        after?: { refunds?: { id?: unknown; status?: unknown }[]; refundMarks?: unknown };
      } | null
    )?.after;
    for (const r of after?.refunds ?? []) seen.add(`${String(r.id)}:${String(r.status)}`);
    if (Array.isArray(after?.refundMarks)) for (const m of after.refundMarks) seen.add(String(m));
  }
  return seen;
}

/**
 * Journals the refunds of `pix` the journal has not seen for this payment
 * (`refund_reported`, once per refund id and status); the money is not touched.
 * In the same transaction, behind a savepoint so a queue failure never fails
 * the booking, the owner's urgent `pixAttention` (B-47 S2) is queued with the
 * state of each refund, one message per report. Returns what was journalled;
 * `cents` leaves out refunds the bank says did not happen (`NAO_REALIZADO`).
 */
async function reportRefunds(
  tx: DbExecutor,
  audit: AuditRecorder,
  pix: ReceivedPix,
  payment: { id: string; amountCents: number; orderId: string | null },
): Promise<RefundsReported> {
  const none = { count: 0, cents: 0 };
  if (pix.refunds.length === 0) return none;
  const seen = await reportedRefunds(tx, payment.id);
  const fresh: PixRefund[] = pix.refunds.filter(
    (r) => !seen.has(`${r.id}:${r.status}`) && !seen.has(refundMark(r)),
  );
  if (fresh.length === 0) return none;
  const total = fresh.filter(countsAsRefunded).reduce((sum, r) => sum + r.amountCents, 0);
  const marks = fresh.map(refundMark);
  audit.record({
    section: "finance",
    action: "refund_reported",
    entityType: "payment",
    entityId: payment.id,
    summaryRu: `Банк сообщил о возврате Pix на ${formatMoney(total)} из ${formatMoney(payment.amountCents)} (${fresh
      .map((r) => `${formatMoney(r.amountCents)}: ${r.status}`)
      .join(", ")}): проверьте оплату`,
    diff: {
      after: {
        e2eId: pix.e2eId,
        orderId: payment.orderId,
        refunds: fresh.map((r) => ({ id: r.id, amountCents: r.amountCents, status: r.status })),
        refundMarks: marks,
      },
    },
  });
  try {
    await tx.transaction(async (sp) => {
      const [order] = payment.orderId
        ? await sp
            .select({ number: schema.orders.number })
            .from(schema.orders)
            .where(eq(schema.orders.id, payment.orderId))
        : [];
      const refund = {
        refunds: fresh.map((r) => ({ amountCents: r.amountCents, status: r.status })),
        paidCents: payment.amountCents,
        orderNumber: order ? orderNumber(order.number) : null,
      };
      await queueNotification(
        sp,
        {
          event: "pixAttention",
          entityType: "payment",
          // One message per report: two refunds of one Pix within the 10-minute dedupe are both told.
          entityId: `${payment.id}:${createHash("sha256").update(marks.join(","), "utf8").digest("hex").slice(0, 12)}`,
          texts: { ru: pixRefundText(refund, "ru"), "pt-BR": pixRefundText(refund, "pt-BR") },
        },
        new Date(),
        { inTransaction: true },
      );
    });
  } catch (error) {
    console.error("[pix] refund alert not queued:", (error as Error).name);
  }
  return { count: fresh.length, cents: total };
}

/**
 * A known Pix again: the payment is not booked twice; new refunds are journalled once, and its
 * `DEVOLVIDO` refunds that have no row yet are booked (S1d), with the order's state after them.
 */
async function repeat(
  tx: DbExecutor,
  audit: AuditRecorder,
  pix: ReceivedPix,
  payment: { id: string; amountCents: number; orderId: string | null; paidAt: Date },
  now: Date,
): Promise<BookingOutcome> {
  const reported = await reportRefunds(tx, audit, pix, payment);
  const outcome: BookingOutcome = {
    kind: "duplicate",
    paymentId: payment.id,
    refundsReported: reported.count,
    refundCentsReported: reported.cents,
  };
  if (!pix.refunds.some((r) => r.status === "DEVOLVIDO")) return outcome;
  // The booking's lock order: the EndToEndId (held), the order, then the payment.
  const [order] = payment.orderId
    ? await tx
        .select({
          id: schema.orders.id,
          number: schema.orders.number,
          cityId: schema.orders.cityId,
          status: schema.orders.status,
          finalAmountCents: schema.orders.finalAmountCents,
          paidAt: schema.orders.paidAt,
          paidOverrideBy: schema.orders.paidOverrideBy,
        })
        .from(schema.orders)
        .where(eq(schema.orders.id, payment.orderId))
        .for("update")
    : [];
  const booked = await bookBankRefunds(tx, audit, pix, payment, order ?? null, now);
  const refundsBooked = bookedOf(booked);
  if (!anyBooked(refundsBooked)) return outcome;
  const after = order ? await applyBankRefunds(tx, audit, order, payment.id, booked.booked, now) : null;
  return {
    ...outcome,
    refundsBooked,
    ...(after && after.orderStatus !== order!.status && { orderStatus: after.orderStatus }),
  };
}

async function insertPayment(
  tx: DbExecutor,
  pix: ReceivedPix,
  meta: BookingSource,
  link: { orderId: string; chargeId: string; txid: string } | { txid: string | null },
): Promise<string> {
  const [row] = await tx
    .insert(schema.payments)
    .values({
      orderId: "orderId" in link ? link.orderId : null,
      pixChargeId: "chargeId" in link ? link.chargeId : null,
      method: "pix",
      amountCents: pix.amountCents,
      status: "confirmed",
      txid: link.txid,
      e2eId: pix.e2eId,
      paidAt: pix.paidAt,
      payerNameMasked: pix.payerNameMasked,
      rawRef: `${meta.provider}:${meta.source}`,
    })
    .returning({ id: schema.payments.id });
  return row.id;
}

async function insertIncome(
  tx: DbExecutor,
  audit: AuditRecorder,
  pix: ReceivedPix,
  paymentId: string,
  order: { id: string; number: number; cityId: string } | null,
): Promise<void> {
  const description = order
    ? `Оплата заказа ${orderNumber(order.number)} · Pix`
    : `Pix без заказа${pix.payerNameMasked ? ` · ${pix.payerNameMasked}` : ""}`;
  const values = {
    type: "income" as const,
    category: "services" as const,
    amountCents: pix.amountCents,
    date: localDate(pix.paidAt),
    method: "pix" as const,
    description,
    orderId: order?.id ?? null,
    paymentId,
    cityId: order?.cityId ?? null,
  };
  const [entry] = await tx
    .insert(schema.ledgerEntries)
    .values(values)
    .returning({ id: schema.ledgerEntries.id });
  audit.record({
    section: "finance",
    action: "create",
    entityType: "ledger_entry",
    entityId: entry.id,
    summaryRu: `Доход ${formatMoney(pix.amountCents)}: ${description}`,
    diff: { after: values },
  });
}

/**
 * Books `pix` inside an open transaction with the `system` row scope. Writes
 * nothing for a plain repeat (the caller then has no journal entry: use
 * `bookPix`, which ends such a transaction cleanly).
 */
export async function bookReceivedPix(
  tx: DbExecutor,
  audit: AuditRecorder,
  pix: ReceivedPix,
  meta: BookingSource,
  now: Date = new Date(),
): Promise<BookingOutcome> {
  checkPix(pix);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pix:${pix.e2eId}`}, 0))`);

  const [known] = await tx
    .select({
      id: schema.payments.id,
      amountCents: schema.payments.amountCents,
      orderId: schema.payments.orderId,
      paidAt: schema.payments.paidAt,
    })
    .from(schema.payments)
    .where(eq(schema.payments.e2eId, pix.e2eId));
  if (known) return repeat(tx, audit, pix, known, now);

  const txid = pix.txid !== null && isValidTxid(pix.txid) ? pix.txid : null;
  const [charge] = txid
    ? await tx
        .select({ id: schema.pixCharges.id, orderId: schema.pixCharges.orderId })
        .from(schema.pixCharges)
        .where(eq(schema.pixCharges.txid, txid))
    : [];

  let reason: UnmatchedReason | null = pix.txid === null ? "no_txid" : charge ? null : "unknown_txid";
  let order: {
    id: string;
    number: number;
    cityId: string;
    status: string;
    finalAmountCents: number | null;
  } | null = null;
  let lockedCharge: { id: string; status: string; amountCents: number } | null = null;
  if (charge) {
    [order] = await tx
      .select({
        id: schema.orders.id,
        number: schema.orders.number,
        cityId: schema.orders.cityId,
        status: schema.orders.status,
        finalAmountCents: schema.orders.finalAmountCents,
      })
      .from(schema.orders)
      .where(eq(schema.orders.id, charge.orderId))
      .for("update");
    [lockedCharge] = await tx
      .select({
        id: schema.pixCharges.id,
        status: schema.pixCharges.status,
        amountCents: schema.pixCharges.amountCents,
      })
      .from(schema.pixCharges)
      .where(eq(schema.pixCharges.id, charge.id))
      .for("update");
    // An erased client (LGPD) pays an old QR: the money is booked as any other, without the name.
    if (!(await orderHasClient(tx, order.id))) pix = { ...pix, payerNameMasked: null };
    if (
      lockedCharge.status !== "active" ||
      !(order.status === "awaiting_payment" || order.status === "partially_paid")
    )
      reason = "charge_closed";
  }

  const payerRu = pix.payerNameMasked ? ` от ${pix.payerNameMasked}` : "";
  if (reason !== null) {
    const paymentId = await insertPayment(tx, pix, meta, { txid });
    const [inbox] = await tx
      .insert(schema.unmatchedPayments)
      .values({ paymentId, reason })
      .returning({ id: schema.unmatchedPayments.id });
    const label = order ? orderNumber(order.number) : null;
    audit.record({
      section: "finance",
      action: "payment_received",
      entityType: "payment",
      entityId: paymentId,
      summaryRu: `Получен Pix ${formatMoney(pix.amountCents)}${payerRu} ${UNMATCHED_RU[reason]}${
        label ? ` заказа ${label}` : ""
      }: ждёт сопоставления`,
      diff: {
        after: {
          e2eId: pix.e2eId,
          txid: pix.txid,
          amountCents: pix.amountCents,
          paidAt: pix.paidAt.toISOString(),
          payerNameMasked: pix.payerNameMasked,
          source: meta.source,
          provider: meta.provider,
          unmatchedId: inbox.id,
          reason,
          chargeOrderId: order?.id ?? null,
          chargeStatus: lockedCharge?.status ?? null,
        },
      },
    });
    await insertIncome(tx, audit, pix, paymentId, null);
    // The bank may already report refunds the first time we see the Pix (e.g. the reconcile job).
    const refunds = await reportRefunds(tx, audit, pix, {
      id: paymentId,
      amountCents: pix.amountCents,
      orderId: null,
    });
    // Rule 5: a Pix the bank already gave back is booked with its refund (here on no order: `none`).
    const refundsBooked = bookedOf(
      await bookBankRefunds(
        tx,
        audit,
        pix,
        { id: paymentId, amountCents: pix.amountCents, paidAt: pix.paidAt, orderId: null },
        null,
        now,
      ),
    );
    return {
      kind: "unmatched",
      paymentId,
      reason,
      orderNumber: label,
      ...(refunds.count > 0 && { refunds }),
      ...(anyBooked(refundsBooked) && { refundsBooked }),
    };
  }

  // Matched: an active charge of an order that waits for money.
  const matchedOrder = order!;
  const matchedCharge = lockedCharge!;
  const label = orderNumber(matchedOrder.number);
  const paymentId = await insertPayment(tx, pix, meta, {
    orderId: matchedOrder.id,
    chargeId: matchedCharge.id,
    txid: txid!,
  });
  await tx
    .update(schema.pixCharges)
    .set({ status: "paid", paidAt: pix.paidAt, updatedAt: now })
    .where(eq(schema.pixCharges.id, matchedCharge.id));
  const finalAmountCents = matchedOrder.finalAmountCents!;
  // What this Pix brought, before any refund the bank already reports on it.
  const brought = (await receivedOf(tx, matchedOrder.id)).receivedCents;
  const paymentNotes: string[] = [];
  if (pix.amountCents !== matchedCharge.amountCents)
    paymentNotes.push(`сумма не совпала со счётом ${formatMoney(matchedCharge.amountCents)}`);
  if (brought > finalAmountCents) paymentNotes.push(`переплата ${formatMoney(brought - finalAmountCents)}`);
  audit.record({
    section: "finance",
    action: "payment_received",
    entityType: "payment",
    entityId: paymentId,
    summaryRu: `Получен Pix ${formatMoney(pix.amountCents)}${payerRu} по заказу ${label}${
      paymentNotes.length > 0 ? ` (${paymentNotes.join(", ")})` : ""
    }`,
    diff: {
      after: {
        e2eId: pix.e2eId,
        txid,
        amountCents: pix.amountCents,
        paidAt: pix.paidAt.toISOString(),
        payerNameMasked: pix.payerNameMasked,
        source: meta.source,
        provider: meta.provider,
        orderId: matchedOrder.id,
        chargeId: matchedCharge.id,
        chargeAmountCents: matchedCharge.amountCents,
      },
    },
  });
  await insertIncome(tx, audit, pix, paymentId, matchedOrder);
  // The bank may already report refunds the first time we see the Pix (e.g. the reconcile job).
  const refunds = await reportRefunds(tx, audit, pix, {
    id: paymentId,
    amountCents: pix.amountCents,
    orderId: matchedOrder.id,
  });
  // Rule 5: a Pix the bank already gave back is booked with its refund in this transaction, before
  // the order's state is read, so money that went back never makes the order paid.
  const refundsBooked = bookedOf(
    await bookBankRefunds(
      tx,
      audit,
      pix,
      { id: paymentId, amountCents: pix.amountCents, paidAt: pix.paidAt, orderId: matchedOrder.id },
      matchedOrder,
      now,
    ),
  );

  // Received money (confirmed payments less their refunds, invariant 2).
  const received = await receivedOf(tx, matchedOrder.id);
  const confirmedCents = received.receivedCents;
  // Received money that a refund already took back to 0 leaves the order waiting (rule 5).
  const orderStatus =
    confirmedCents >= finalAmountCents
      ? ("paid" as const)
      : confirmedCents > 0
        ? ("partially_paid" as const)
        : ("awaiting_payment" as const);
  const orderPaidAt = orderStatus === "paid" ? (received.lastPaidAt ?? pix.paidAt) : null;
  await tx
    .update(schema.orders)
    .set({ status: orderStatus, paidAt: orderPaidAt, updatedAt: now })
    .where(
      and(
        eq(schema.orders.id, matchedOrder.id),
        inArray(schema.orders.status, ["awaiting_payment", "partially_paid"]),
      ),
    );
  const notes: string[] = [];
  if (refundsBooked.count > 0)
    notes.push(
      `банк уже вернул клиенту ${formatMoney(refundsBooked.cents)}, решение по заказу ждёт владельца`,
    );
  const stateRu =
    orderStatus === "paid"
      ? `Заказ ${label} оплачен: подтверждено ${formatMoney(confirmedCents)} из ${formatMoney(finalAmountCents)}`
      : orderStatus === "partially_paid"
        ? `Заказ ${label} оплачен частично: ${formatMoney(confirmedCents)} из ${formatMoney(finalAmountCents)}`
        : `Заказ ${label} ждёт оплату: получено ${formatMoney(confirmedCents)} из ${formatMoney(finalAmountCents)}`;
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: matchedOrder.id,
    summaryRu: `${stateRu}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`,
    diff: {
      before: { status: matchedOrder.status },
      after: {
        status: orderStatus,
        paidAt: orderPaidAt?.toISOString() ?? null,
        confirmedCents,
        finalAmountCents,
        chargeStatus: "paid",
      },
    },
  });

  const paid = orderStatus === "paid" ? await onOrderPaid(tx, audit, matchedOrder.id, now) : null;
  return {
    kind: "booked",
    paymentId,
    orderId: matchedOrder.id,
    orderNumber: label,
    orderStatus,
    confirmedCents,
    finalAmountCents,
    paid,
    ...(refunds.count > 0 && { refunds }),
    ...(anyBooked(refundsBooked) && { refundsBooked }),
  };
}

/** A plain repeat wrote nothing: its transaction ends with no journal entry. */
class NothingWritten extends Error {
  readonly outcome: BookingOutcome;
  constructor(outcome: BookingOutcome) {
    super("nothing written");
    this.name = "NothingWritten";
    this.outcome = outcome;
  }
}

/**
 * Books `pix` in a transaction of its own, as the server, journalled with
 * `context` (`systemContext("webhook")` or `("job")`). Throws BookingError for
 * a record that cannot be booked and AccrualError for a broken payout setting;
 * nothing is written then.
 */
export async function bookPix(
  db: DbExecutor,
  context: AuditContext,
  pix: ReceivedPix,
  meta: BookingSource,
  now: Date = new Date(),
): Promise<BookingOutcome> {
  try {
    return await withAudit(db, context, async (tx, audit) => {
      await setRowScope(tx, systemScope);
      const outcome = await bookReceivedPix(tx, audit, pix, meta, now);
      if (outcome.kind === "duplicate" && outcome.refundsReported === 0 && !outcome.refundsBooked)
        throw new NothingWritten(outcome);
      return outcome;
    });
  } catch (error) {
    if (error instanceof NothingWritten) return error.outcome;
    throw error;
  }
}
