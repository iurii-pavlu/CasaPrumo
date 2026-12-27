/**
 * Partner commissions (B-42, docs/BACKEND.md §4.4 "Partner commissions",
 * `partner_commissions`). Money in integer centavos, rates in basis points.
 *
 * - **Accrual** (`accruePartnerCommission`): when an order turns paid, in the
 *   paying transaction (`onOrderPaid`), a client brought by a partner earns
 *   that partner one commission on the money the order received: base = its
 *   confirmed payments, at most `final_amount_cents` (the owner's decision of
 *   21/12/2026), amount = base × `commission_bp` / 10000, rounded once, half
 *   away from zero (`percentOf`). Only a partner who is
 *   active, has agreed terms (`contract_since` on or before the São Paulo day
 *   of `paid_at`) and a rate above 0 earns one. Base and rate are copied, so a
 *   later change of terms does not rewrite it. Idempotent: one live
 *   commission per order (unique index), so a replayed webhook pays nothing
 *   twice.
 * - **Payout** (`payPartnerCommissions`): the owner pays a partner one or more
 *   accrued commissions at once. One ledger expense (category `payouts`, so
 *   it cannot be edited by hand) for their sum, on the day the owner names;
 *   every commission is marked paid and linked to it. The screen sends the
 *   total it showed: another total (a commission paid or cancelled meanwhile)
 *   is refused as STALE.
 * - **Cancel** (`cancelPartnerCommission`): the owner cancels an accrued
 *   commission or correction with a reason (a refund, a deal with the
 *   partner); a paid one is not cancelled here.
 * - **Undo a payout** (`undoPartnerPayout`): the owner, with a reason; its
 *   commissions are due again and its expense is deleted.
 * - **Correction** (`correctPartnerCommission`, B-42d): the owner's plus or
 *   minus on an order's commission, a row of its own with a reason, paid with
 *   the next payout; a paid row is never rewritten.
 * - **Top-up** (`topUpPartnerCommission`, B-42e): money that came after the
 *   owner marked the order paid by hand earns the partner the rest of the
 *   commission, one row per payment, at the accrual's partner and rate.
 *
 * **One lock order** for everything that touches an order's money and its
 * commissions: the order row first, then its commission rows in a fixed
 * order (order number, created_at, id). A payment locks the order
 * `FOR UPDATE` (B-24, B-27c, B-25c) before the top-up locks the accrual; the
 * owner's payout, undo, cancel and correction take the order rows
 * `FOR KEY SHARE` (`lockOrders`) before any commission row. Without it, a
 * correction holding its accrual would wait on the order for its foreign
 * key while a late payment holding the order waits on the accrual: a
 * deadlock in which the database rolls the payment back.
 *
 * Commissions are the owner's: only the active owner pays or cancels them
 * (row security lets only the owner and the server write the table). Every
 * write has its journal entry in the same transaction (invariant 7).
 */
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { percentOf, sumCents } from "@/lib/money";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { recomputePartnerOverpayment } from "@/server/payments/overpayments";
import { receivedOf } from "@/server/payments/received";
import { localDate, orderNumber } from "@/server/repositories/db/shared";

export type CommissionErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID"
  | "NOT_ACCRUED"
  | "STALE"
  | "NOTHING_TO_PAY"
  | "DUPLICATE"
  | "OVERPAYMENT_LINE";

/** The commission cannot be changed as asked; nothing was written. */
export class CommissionError extends Error {
  readonly code: CommissionErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: CommissionErrorCode, message: string) {
    super(message);
    this.name = "CommissionError";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The earliest payout day a payout may name (as hand-typed ledger rows). */
export const EARLIEST_PAYOUT_DAY = "2020-01-01";
export const REASON_MIN = 5;
export const REASON_MAX = 300;
/** Commissions one payout may cover. */
export const MAX_PER_PAYOUT = 200;
/** The largest correction the owner types at once: R$ 1.000.000,00. */
export const MAX_CORRECTION_CENTS = 100_000_000;

const METHODS = ["pix", "cash", "card", "transfer"] as const;
export type CommissionMethod = (typeof METHODS)[number];
const METHOD_RU: Record<CommissionMethod, string> = {
  pix: "Pix",
  cash: "наличные",
  card: "карта",
  transfer: "перевод",
};

/** dd.mm.yyyy for the journal. */
const ruDay = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
/** 1000 → "10%", 750 → "7,5%". */
export const rateText = (bp: number) =>
  `${(bp / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 })}%`;

const isCalendarDay = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** The commission of an order: its base times the rate, half away from zero. */
export function commissionCents(baseCents: number, rateBp: number): number {
  return percentOf(baseCents, rateBp);
}

export type AccrualOutcome =
  | { accrued: true; commissionId: string; amountCents: number }
  | {
      accrued: false;
      reason:
        | "no_partner"
        | "not_active"
        | "no_terms"
        | "terms_later"
        | "zero_rate"
        | "not_received"
        | "zero_amount"
        | "already_accrued"
        | "owner_cancelled";
    };

const NOT_ACCRUED_RU = {
  not_active: (p: { status: string }) =>
    `партнёр ${p.status === "paused" ? "на паузе" : "ещё в переговорах"}`,
  no_terms: () => "у партнёра нет условий договора",
  terms_later: (p: { since: string | null }) => `условия действуют только с ${ruDay(p.since ?? "")}`,
  zero_rate: () => "ставка комиссии 0%",
  not_received: () => "по заказу не получено ни одного подтверждённого платежа",
  zero_amount: () => "комиссия меньше R$ 0,01",
} as const;

/**
 * Accrues the commission of a paid order, if its client was brought by a
 * partner with terms. Call inside the transaction that made the order paid,
 * with the order row locked and the `system` row scope (`onOrderPaid`).
 * The base is the money the order actually received (its confirmed
 * payments, the owner's decision of 21/12/2026), at most the order's final
 * amount: an overpayment earns nothing extra, and an order the owner marked
 * paid by hand with less received earns the partner a share of what came in.
 * Journals what it accrues, and once, on the order, why a partner's client
 * earned the partner nothing (paused or prospect partner, no terms, terms
 * that start after the payment day, a 0 % rate, no money received or a
 * commission under one centavo), so the owner sees it.
 *
 * An order paid again after a payment of it was cancelled as a mistake (S1)
 * reuses the partner and rate of the accrual that cancel removed, when the
 * new paid day is not later than the day that accrual was made: the money's
 * day did not move, so the terms of that day hold (the owner's decision of
 * 22/12/2026, terms on the day the money arrives), whatever the partner's
 * terms or status are now. When the order's latest accrual was cancelled by
 * the owner (not with a payment), nothing is accrued again: the owner's
 * decision stands, as for a top-up, and the order's journal says so.
 */
export async function accruePartnerCommission(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number; finalAmountCents: number | null; paidAt: Date | null },
  /**
   * B-42e, the owner's decision of 22/12/2026: a first accrual on money that came after the owner
   * marked the order paid with nothing (or too little) received. `order.paidAt` is then the time
   * that money came, so the partner, status and terms are those of the day the money arrives.
   */
  late?: { paymentId: string; paymentCents: number; markReason: string },
): Promise<AccrualOutcome> {
  const paidDay = localDate(order.paidAt ?? new Date());
  // The order's latest accrual, whatever became of it.
  const [latest] = await tx
    .select({
      id: schema.partnerCommissions.id,
      status: schema.partnerCommissions.status,
      cancelledByPaymentId: schema.partnerCommissions.cancelledByPaymentId,
      partnerId: schema.partnerCommissions.partnerId,
      rateBp: schema.partnerCommissions.rateBp,
      amountCents: schema.partnerCommissions.amountCents,
      createdAt: schema.partnerCommissions.createdAt,
      name: schema.partners.name,
    })
    .from(schema.partnerCommissions)
    .innerJoin(schema.partners, eq(schema.partners.id, schema.partnerCommissions.partnerId))
    .where(
      and(eq(schema.partnerCommissions.orderId, order.id), eq(schema.partnerCommissions.kind, "accrual")),
    )
    .orderBy(desc(schema.partnerCommissions.createdAt), desc(schema.partnerCommissions.id))
    .limit(1);
  // Still live (accrued, or paid and kept when a payment was cancelled): nothing to accrue,
  // whatever the partner's terms are now.
  if (latest && latest.status !== "cancelled") return { accrued: false, reason: "already_accrued" };
  if (latest?.status === "cancelled" && latest.cancelledByPaymentId === null) {
    audit.record({
      section: "partners",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: `Заказ ${orderNumber(order.number)} оплачен, комиссия партнёру «${latest.name}» не начислена снова: владелец отменил её (${formatMoney(Number(latest.amountCents))})`,
      diff: {
        after: {
          partnerId: latest.partnerId,
          reason: "owner_cancelled",
          cancelledCommissionId: latest.id,
          paidDay,
        },
      },
    });
    return { accrued: false, reason: "owner_cancelled" };
  }
  const previous = latest?.status === "cancelled" ? latest : null;
  // A late first accrual (B-42e) takes the terms of the day the money arrives, never old ones.
  const reused = !late && previous && paidDay <= localDate(previous.createdAt) ? previous : null;
  const [current] = reused
    ? []
    : await tx
        .select({
          partnerId: schema.partners.id,
          name: schema.partners.name,
          status: schema.partners.status,
          commissionBp: schema.partners.commissionBp,
          contractSince: schema.partners.contractSince,
          partnerDeleted: schema.partners.deletedAt,
        })
        .from(schema.orders)
        .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
        .innerJoin(schema.partners, eq(schema.partners.id, schema.clients.partnerId))
        .where(eq(schema.orders.id, order.id));
  const row = reused
    ? {
        partnerId: reused.partnerId,
        name: reused.name,
        status: "active" as const,
        commissionBp: reused.rateBp,
        // The terms held on the money's day: nothing here to check again.
        contractSince: paidDay,
        partnerDeleted: null,
      }
    : current;
  if (!row || row.partnerDeleted) return { accrued: false, reason: "no_partner" };
  // The money the order holds: confirmed payments less their refunds (S1).
  const { receivedCents } = await receivedOf(tx, order.id);
  const finalCents = order.finalAmountCents ?? 0;
  const base = Math.min(receivedCents, finalCents);
  const amount = commissionCents(base, row.commissionBp);
  const skipped: keyof typeof NOT_ACCRUED_RU | null =
    row.status !== "active"
      ? "not_active"
      : !row.contractSince
        ? "no_terms"
        : row.contractSince > paidDay
          ? "terms_later"
          : row.commissionBp <= 0
            ? "zero_rate"
            : base <= 0
              ? "not_received"
              : amount <= 0
                ? "zero_amount"
                : null;
  if (skipped) {
    const why = NOT_ACCRUED_RU[skipped]({ status: row.status, since: row.contractSince });
    audit.record({
      section: "partners",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: late
        ? `Доплата ${formatMoney(late.paymentCents)} по заказу ${orderNumber(order.number)}, комиссия партнёру «${row.name}» не начислена на день поступления денег: ${why}`
        : `Заказ ${orderNumber(order.number)} оплачен, комиссия партнёру «${row.name}» не начислена: ${why}`,
      diff: {
        after: {
          partnerId: row.partnerId,
          // A late check keeps the mark's reason as the one that still waits for money (`no_accrual`),
          // so the next payment checks the terms of its own day again.
          ...(late
            ? {
                reason: "no_accrual",
                lateReason: skipped,
                markReason: late.markReason,
                paymentId: late.paymentId,
                paymentCents: late.paymentCents,
              }
            : { reason: skipped }),
          status: row.status,
          contractSince: row.contractSince,
          rateBp: row.commissionBp,
          paidDay,
          receivedCents,
          finalAmountCents: finalCents,
        },
      },
    });
    return { accrued: false, reason: skipped };
  }
  const [inserted] = await tx
    .insert(schema.partnerCommissions)
    .values({
      partnerId: row.partnerId,
      orderId: order.id,
      baseCents: base,
      rateBp: row.commissionBp,
      amountCents: amount,
      status: "accrued",
    })
    .onConflictDoNothing()
    .returning({ id: schema.partnerCommissions.id });
  if (!inserted) return { accrued: false, reason: "already_accrued" };
  audit.record({
    section: "partners",
    action: "create",
    entityType: "partner_commission",
    entityId: inserted.id,
    summaryRu: `Комиссия партнёру «${row.name}» за заказ ${orderNumber(order.number)}${late ? ` (после доплаты ${formatMoney(late.paymentCents)}, условия на день поступления денег)` : ""}: ${formatMoney(amount)} (${rateText(row.commissionBp)} от ${base < finalCents ? `полученных ${formatMoney(base)} из ${formatMoney(finalCents)}` : formatMoney(base)})${reused ? `, на условиях прежнего начисления от ${ruDay(localDate(reused.createdAt))}` : ""}`,
    diff: {
      after: {
        partnerId: row.partnerId,
        orderId: order.id,
        ...(late && {
          late: true,
          paymentId: late.paymentId,
          markReason: late.markReason,
          termsDay: paidDay,
        }),
        baseCents: base,
        rateBp: row.commissionBp,
        amountCents: amount,
        status: "accrued",
        receivedCents,
        finalAmountCents: finalCents,
        ...(reused && { termsOfAccrualOn: localDate(reused.createdAt) }),
      },
    },
  });
  return { accrued: true, commissionId: inserted.id, amountCents: amount };
}

/** The active owner, with the owner's row scope set on `tx`. */
async function assertOwner(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new CommissionError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new CommissionError("FORBIDDEN", "Only the active owner pays or cancels partner commissions");
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
}

export interface PayoutRequest {
  partnerId: string;
  commissionIds: readonly string[];
  /** Total the screen showed for these commissions, in centavos. */
  expectedTotalCents: number;
  method: string;
  /** São Paulo day the money left, `YYYY-MM-DD`. */
  paidOn: string;
}

export interface PaidPayout {
  ledgerEntryId: string;
  totalCents: number;
  count: number;
}

/**
 * Pays `commissionIds` of `partnerId` with one ledger expense. Refused:
 * FORBIDDEN, INVALID (method, day, list), NOT_FOUND (partner or a
 * commission not of this partner), NOT_ACCRUED (one is paid or cancelled),
 * STALE (another total than the screen showed), NOTHING_TO_PAY (a total of 0).
 */
export async function payPartnerCommissions(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: PayoutRequest,
  now: Date = new Date(),
): Promise<PaidPayout> {
  await assertOwner(tx, actorId);
  const ids = [...new Set(request.commissionIds)];
  if (ids.length === 0 || ids.length > MAX_PER_PAYOUT || ids.some((id) => !UUID.test(id)))
    throw new CommissionError("INVALID", "Name 1 to 200 commissions");
  if (!(METHODS as readonly string[]).includes(request.method))
    throw new CommissionError("INVALID", "Unknown payment method");
  const method = request.method as CommissionMethod;
  if (
    !isCalendarDay(request.paidOn) ||
    request.paidOn < EARLIEST_PAYOUT_DAY ||
    request.paidOn > localDate(now)
  )
    throw new CommissionError("INVALID", "The payout day must be a real day, not in the future");
  if (!Number.isSafeInteger(request.expectedTotalCents) || request.expectedTotalCents < 0)
    throw new CommissionError("INVALID", "The total is not a number of centavos");
  if (!UUID.test(request.partnerId)) throw new CommissionError("NOT_FOUND", "No such partner");

  const [partner] = await tx
    .select({ id: schema.partners.id, name: schema.partners.name, cityId: schema.partners.cityId })
    .from(schema.partners)
    .where(and(eq(schema.partners.id, request.partnerId), isNull(schema.partners.deletedAt)));
  if (!partner) throw new CommissionError("NOT_FOUND", "No such partner");

  // The orders first, then the commission rows (one lock order).
  const owners = await tx
    .select({ orderId: schema.partnerCommissions.orderId })
    .from(schema.partnerCommissions)
    .where(inArray(schema.partnerCommissions.id, ids));
  await lockOrders(
    tx,
    owners.map((o) => o.orderId),
  );
  const rows = await tx
    .select({
      id: schema.partnerCommissions.id,
      partnerId: schema.partnerCommissions.partnerId,
      status: schema.partnerCommissions.status,
      amountCents: schema.partnerCommissions.amountCents,
      orderNumber: schema.orders.number,
      orderCityId: schema.orders.cityId,
    })
    .from(schema.partnerCommissions)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.partnerCommissions.orderId))
    .where(inArray(schema.partnerCommissions.id, ids))
    .orderBy(
      asc(schema.orders.number),
      asc(schema.partnerCommissions.createdAt),
      asc(schema.partnerCommissions.id),
    )
    .for("update", { of: schema.partnerCommissions });
  if (rows.length !== ids.length || rows.some((r) => r.partnerId !== partner.id))
    throw new CommissionError("NOT_FOUND", "A commission is not this partner's");
  if (rows.some((r) => r.status !== "accrued"))
    throw new CommissionError("NOT_ACCRUED", "A commission was already paid or cancelled");
  const total = sumCents(rows.map((r) => r.amountCents));
  if (total !== request.expectedTotalCents)
    throw new CommissionError("STALE", "The commissions add up to another total than the screen showed");
  if (total <= 0) throw new CommissionError("NOTHING_TO_PAY", "These commissions add up to 0");

  // A correction pays with its order: name each order once.
  const orders = [...new Set(rows.map((r) => orderNumber(r.orderNumber)))];
  // The P&L city: the orders' own when they share one, else the partner's.
  const cities = new Set(rows.map((r) => r.orderCityId));
  const cityId = cities.size === 1 ? rows[0]!.orderCityId : partner.cityId;
  const [entry] = await tx
    .insert(schema.ledgerEntries)
    .values({
      type: "expense",
      category: "payouts",
      amountCents: total,
      date: request.paidOn,
      method,
      description: `Комиссия партнёру «${partner.name}»: ${orders.join(", ")}`,
      cityId,
      createdBy: actorId,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.ledgerEntries.id });
  await tx
    .update(schema.partnerCommissions)
    .set({ status: "paid", paidAt: now, method, ledgerEntryId: entry!.id, updatedAt: now })
    .where(inArray(schema.partnerCommissions.id, ids));

  audit.record({
    section: "partners",
    action: "update",
    entityType: "partner",
    entityId: partner.id,
    summaryRu: `Выплачена комиссия партнёру «${partner.name}»: ${formatMoney(total)} за ${orders.join(", ")} (${METHOD_RU[method]}, ${ruDay(request.paidOn)})`,
    diff: {
      after: {
        ledgerEntryId: entry!.id,
        totalCents: total,
        method,
        paidOn: request.paidOn,
        commissionIds: rows.map((r) => r.id),
      },
    },
  });
  audit.record({
    section: "finance",
    action: "create",
    entityType: "ledger_entry",
    entityId: entry!.id,
    summaryRu: `Расход ${formatMoney(total)} от ${ruDay(request.paidOn)} (выплаты: комиссия партнёру)`,
    diff: {
      after: { type: "expense", category: "payouts", amountCents: total, date: request.paidOn, method },
    },
  });
  return { ledgerEntryId: entry!.id, totalCents: total, count: rows.length };
}

/** Cancels an accrued commission with the owner's reason. */
export async function cancelPartnerCommission(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: { commissionId: string; reason: string },
  now: Date = new Date(),
): Promise<void> {
  await assertOwner(tx, actorId);
  const reason = request.reason.replace(/\s+/g, " ").trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX)
    throw new CommissionError("INVALID", `The reason takes ${REASON_MIN}–${REASON_MAX} characters`);
  if (!UUID.test(request.commissionId)) throw new CommissionError("NOT_FOUND", "No such commission");
  // The order first, then its live rows, then this one (one lock order).
  const [where] = await tx
    .select({ orderId: schema.partnerCommissions.orderId })
    .from(schema.partnerCommissions)
    .where(eq(schema.partnerCommissions.id, request.commissionId));
  if (!where) throw new CommissionError("NOT_FOUND", "No such commission");
  await lockOrders(tx, [where.orderId]);
  const live = await liveRowsOf(tx, where.orderId);
  const [row] = await tx
    .select({
      id: schema.partnerCommissions.id,
      status: schema.partnerCommissions.status,
      kind: schema.partnerCommissions.kind,
      orderId: schema.partnerCommissions.orderId,
      amountCents: schema.partnerCommissions.amountCents,
      overpaymentId: schema.partnerCommissions.overpaymentId,
      partnerName: schema.partners.name,
      orderNumber: schema.orders.number,
    })
    .from(schema.partnerCommissions)
    .innerJoin(schema.partners, eq(schema.partners.id, schema.partnerCommissions.partnerId))
    .innerJoin(schema.orders, eq(schema.orders.id, schema.partnerCommissions.orderId))
    .where(eq(schema.partnerCommissions.id, request.commissionId))
    .for("update", { of: schema.partnerCommissions });
  if (!row) throw new CommissionError("NOT_FOUND", "No such commission");
  // A line that withholds an overpayment or gives it back belongs to that decision (S1c-2).
  if (row.overpaymentId)
    throw new CommissionError("OVERPAYMENT_LINE", "This line belongs to an overpayment decision");
  if (row.status !== "accrued")
    throw new CommissionError("NOT_ACCRUED", "Only an accrued commission is cancelled");
  if (row.kind === "accrual" && live.some((r) => r.kind !== "accrual"))
    throw new CommissionError("INVALID", "Cancel the order's corrections and top-ups first");
  if (sumCents(live.filter((r) => r.id !== row.id).map((r) => r.amountCents)) < 0)
    throw new CommissionError("INVALID", "The order's commission would become negative");
  await tx
    .update(schema.partnerCommissions)
    .set({ status: "cancelled", updatedAt: now })
    .where(eq(schema.partnerCommissions.id, row.id));
  audit.record({
    section: "partners",
    action: "update",
    entityType: "partner_commission",
    entityId: row.id,
    summaryRu: `${KIND_RU[row.kind]} партнёру «${row.partnerName}» за заказ ${orderNumber(row.orderNumber)} (${signedMoney(row.amountCents, row.kind)}) отменена: ${reason}`,
    diff: { before: { status: "accrued" }, after: { status: "cancelled", reason } },
  });
  // What the partner was paid or is owed changed: an open overpayment shows it before a decision.
  await recomputePartnerOverpayment(tx, audit, row.orderId, now);
}

/**
 * Undoes a payout made by mistake (owner only, with a reason of 5–300
 * characters): in one transaction the payout's commissions return to
 * accrued (no `paid_at`, `method` or ledger link), its ledger expense is
 * soft-deleted, and both are journalled with the ledger row's id. Refused:
 * NOT_FOUND (no such payout, or it is not a partner payout), NOT_ACCRUED
 * (already undone).
 */
export async function undoPartnerPayout(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: { ledgerEntryId: string; reason: string },
  now: Date = new Date(),
): Promise<{ count: number; totalCents: number }> {
  await assertOwner(tx, actorId);
  const reason = request.reason.replace(/\s+/g, " ").trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX)
    throw new CommissionError("INVALID", `The reason takes ${REASON_MIN}–${REASON_MAX} characters`);
  if (!UUID.test(request.ledgerEntryId)) throw new CommissionError("NOT_FOUND", "No such payout");
  const [entry] = await tx
    .select({
      id: schema.ledgerEntries.id,
      amountCents: schema.ledgerEntries.amountCents,
      date: schema.ledgerEntries.date,
      deletedAt: schema.ledgerEntries.deletedAt,
    })
    .from(schema.ledgerEntries)
    .where(eq(schema.ledgerEntries.id, request.ledgerEntryId))
    .for("update");
  if (!entry) throw new CommissionError("NOT_FOUND", "No such payout");
  const paidOrders = await tx
    .select({ orderId: schema.partnerCommissions.orderId })
    .from(schema.partnerCommissions)
    .where(eq(schema.partnerCommissions.ledgerEntryId, entry.id));
  await lockOrders(
    tx,
    paidOrders.map((o) => o.orderId),
  );
  const rows = await tx
    .select({
      id: schema.partnerCommissions.id,
      partnerId: schema.partnerCommissions.partnerId,
      amountCents: schema.partnerCommissions.amountCents,
      orderNumber: schema.orders.number,
      partnerName: schema.partners.name,
    })
    .from(schema.partnerCommissions)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.partnerCommissions.orderId))
    .innerJoin(schema.partners, eq(schema.partners.id, schema.partnerCommissions.partnerId))
    .where(eq(schema.partnerCommissions.ledgerEntryId, entry.id))
    .orderBy(
      asc(schema.orders.number),
      asc(schema.partnerCommissions.createdAt),
      asc(schema.partnerCommissions.id),
    )
    .for("update", { of: schema.partnerCommissions });
  if (rows.length === 0) {
    // A ledger row that paid no commission: another kind of expense, or a payout already undone.
    if (entry.deletedAt) throw new CommissionError("NOT_ACCRUED", "This payout was already undone");
    throw new CommissionError("NOT_FOUND", "This ledger row is not a partner payout");
  }
  if (entry.deletedAt) throw new CommissionError("NOT_ACCRUED", "This payout was already undone");

  await tx
    .update(schema.partnerCommissions)
    .set({ status: "accrued", paidAt: null, method: null, ledgerEntryId: null, updatedAt: now })
    .where(eq(schema.partnerCommissions.ledgerEntryId, entry.id));
  await tx
    .update(schema.ledgerEntries)
    .set({ deletedAt: now, updatedAt: now })
    .where(eq(schema.ledgerEntries.id, entry.id));

  const orders = [...new Set(rows.map((r) => orderNumber(r.orderNumber)))];
  const total = sumCents(rows.map((r) => r.amountCents));
  audit.record({
    section: "partners",
    action: "update",
    entityType: "partner",
    entityId: rows[0]!.partnerId,
    summaryRu: `Выплата комиссии партнёру «${rows[0]!.partnerName}» отменена: ${formatMoney(total)} за ${orders.join(", ")}; причина: ${reason}`,
    diff: {
      before: { status: "paid", ledgerEntryId: entry.id },
      after: { status: "accrued", ledgerEntryId: null, reason, commissionIds: rows.map((r) => r.id) },
    },
  });
  audit.record({
    section: "finance",
    action: "delete",
    entityType: "ledger_entry",
    entityId: entry.id,
    summaryRu: `Расход ${formatMoney(entry.amountCents)} от ${ruDay(entry.date)} удалён: выплата комиссии партнёру отменена`,
    diff: {
      before: { amountCents: entry.amountCents, date: entry.date, deleted: false },
      after: { deleted: true, reason },
    },
  });
  // S1c-3: commission for an order that is no longer paid does not become payable again: it is
  // cancelled as for an unpaid order (with the payment that unpaid it), and the partner's
  // overpayment is worked out again, since less was paid now.
  const unpaid = await tx
    .select({ id: schema.orders.id, number: schema.orders.number })
    .from(schema.orders)
    .where(
      and(
        inArray(schema.orders.id, [...new Set(paidOrders.map((o) => o.orderId))]),
        ne(schema.orders.status, "paid"),
      ),
    )
    .orderBy(schema.orders.id);
  for (const order of unpaid) {
    const [why] = await tx
      .select({ paymentId: schema.overpayments.paymentId })
      .from(schema.overpayments)
      .where(eq(schema.overpayments.orderId, order.id))
      .orderBy(desc(schema.overpayments.createdAt))
      .limit(1);
    // Else the order's newest payment cancelled or refunded (data from before the overpayments).
    const [fallback] = why
      ? [why]
      : await tx
          .select({ paymentId: schema.payments.id })
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.orderId, order.id),
              sql`(${schema.payments.status} = 'reversed' or exists (select 1 from payment_refunds r
                     where r.payment_id = ${schema.payments.id} and r.reversed_at is null))`,
            ),
          )
          .orderBy(desc(schema.payments.createdAt))
          .limit(1);
    if (fallback)
      await dropOrderCommissions(
        tx,
        audit,
        order,
        fallback.paymentId,
        "выплата отменена, а заказ не оплачен",
        now,
      );
    else
      audit.record({
        section: "partners",
        action: "update",
        entityType: "order",
        entityId: order.id,
        summaryRu: `Заказ ${orderNumber(order.number)} не оплачен, а комиссия партнёру снова к выплате: не найден платёж, который снял оплату. Проверьте заказ и отмените комиссию вручную`,
        diff: { after: { ledgerEntryId: entry.id } },
      });
    await recomputePartnerOverpayment(tx, audit, order.id, now);
  }
  return { count: rows.length, totalCents: total };
}

/**
 * Locks the order rows of `orderIds` `FOR KEY SHARE`, by id: the first lock of
 * every commission write (see «One lock order» above). It waits for a payment
 * that holds an order `FOR UPDATE` and lets other commission writes through.
 */
async function lockOrders(tx: DbExecutor, orderIds: readonly string[]): Promise<void> {
  const ids = [...new Set(orderIds)];
  if (ids.length === 0) return;
  await tx
    .select({ id: schema.orders.id })
    .from(schema.orders)
    .where(inArray(schema.orders.id, ids))
    .orderBy(asc(schema.orders.id))
    .for("key share");
}

/**
 * The order's commission rows still counting (accrued or paid), locked:
 * corrections and cancels serialise. First the order's accrual rows are
 * locked on their own (the earliest rows, as the top-up locks them), so that
 * the read of the live rows is a new statement that sees a row another
 * writer committed while this one waited.
 */
async function liveRowsOf(tx: DbExecutor, orderId: string) {
  await tx
    .select({ id: schema.partnerCommissions.id })
    .from(schema.partnerCommissions)
    .where(and(eq(schema.partnerCommissions.orderId, orderId), eq(schema.partnerCommissions.kind, "accrual")))
    .orderBy(asc(schema.partnerCommissions.createdAt), asc(schema.partnerCommissions.id))
    .for("update");
  return tx
    .select({
      id: schema.partnerCommissions.id,
      kind: schema.partnerCommissions.kind,
      amountCents: schema.partnerCommissions.amountCents,
    })
    .from(schema.partnerCommissions)
    .where(
      and(eq(schema.partnerCommissions.orderId, orderId), ne(schema.partnerCommissions.status, "cancelled")),
    )
    .orderBy(asc(schema.partnerCommissions.createdAt), asc(schema.partnerCommissions.id))
    .for("update");
}

const KIND_RU = {
  accrual: "Комиссия",
  correction: "Корректировка комиссии",
  top_up: "Доначисление комиссии",
} as const;

/** "+R$ 10,00" / "−R$ 10,00" for a correction, the plain amount for an accrual or top-up. */
function signedMoney(cents: number, kind: "accrual" | "correction" | "top_up"): string {
  if (kind !== "correction") return formatMoney(cents);
  return `${cents < 0 ? "−" : "+"}${formatMoney(Math.abs(cents))}`;
}

/**
 * The owner's correction of an order's partner commission (B-42d), plus or
 * minus, with a reason: a row of its own (`kind` correction, accrued), paid
 * with the next payout like any commission; the accrual and any paid row are
 * never rewritten. `commissionId` names the order's accrual (accrued or
 * paid). The order's commission (its accrual and corrections still counting)
 * may not become negative. `expectedOrderTotalCents` is the order's total the
 * screen showed: another total under the row locks (a correction, cancel
 * or top-up saved meanwhile, a second tap) is refused as STALE, so a
 * correction is never stacked on a figure the owner did not see. Refused:
 * FORBIDDEN, NOT_FOUND, INVALID (zero, too large, a reason of other than
 * 5–300 characters, the total below zero), NOT_ACCRUED (the accrual was
 * cancelled), STALE. Journal: section partners,
 * `create` on the correction, with the amount, the order's new total and
 * the reason.
 */
export async function correctPartnerCommission(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: { commissionId: string; amountCents: number; reason: string; expectedOrderTotalCents: number },
  now: Date = new Date(),
): Promise<{ correctionId: string; orderTotalCents: number }> {
  await assertOwner(tx, actorId);
  const reason = request.reason.replace(/\s+/g, " ").trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX)
    throw new CommissionError("INVALID", `The reason takes ${REASON_MIN}–${REASON_MAX} characters`);
  const amount = request.amountCents;
  if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > MAX_CORRECTION_CENTS)
    throw new CommissionError("INVALID", "The correction is a non-zero amount up to R$ 1.000.000,00");
  if (!UUID.test(request.commissionId)) throw new CommissionError("NOT_FOUND", "No such commission");
  // The order first, then its live rows (the accrual among them): one lock order with a late
  // payment, which holds the order before it locks the accrual.
  const [where] = await tx
    .select({ orderId: schema.partnerCommissions.orderId })
    .from(schema.partnerCommissions)
    .where(eq(schema.partnerCommissions.id, request.commissionId));
  if (!where) throw new CommissionError("NOT_FOUND", "No such commission");
  await lockOrders(tx, [where.orderId]);
  const live = await liveRowsOf(tx, where.orderId);
  const [target] = await tx
    .select({
      id: schema.partnerCommissions.id,
      partnerId: schema.partnerCommissions.partnerId,
      orderId: schema.partnerCommissions.orderId,
      kind: schema.partnerCommissions.kind,
      status: schema.partnerCommissions.status,
      baseCents: schema.partnerCommissions.baseCents,
      rateBp: schema.partnerCommissions.rateBp,
      partnerName: schema.partners.name,
      orderNumber: schema.orders.number,
    })
    .from(schema.partnerCommissions)
    .innerJoin(schema.partners, eq(schema.partners.id, schema.partnerCommissions.partnerId))
    .innerJoin(schema.orders, eq(schema.orders.id, schema.partnerCommissions.orderId))
    .where(eq(schema.partnerCommissions.id, request.commissionId))
    .for("update", { of: schema.partnerCommissions });
  if (!target || target.kind !== "accrual") throw new CommissionError("NOT_FOUND", "No such commission");
  if (target.status === "cancelled")
    throw new CommissionError("NOT_ACCRUED", "A cancelled commission is not corrected");
  const before = sumCents(live.map((r) => r.amountCents));
  if (before !== request.expectedOrderTotalCents)
    throw new CommissionError("STALE", "The order's commission changed since the page was loaded");
  const total = before + amount;
  if (total < 0) throw new CommissionError("INVALID", "The order's commission would become negative");

  const [inserted] = await tx
    .insert(schema.partnerCommissions)
    .values({
      partnerId: target.partnerId,
      orderId: target.orderId,
      baseCents: target.baseCents,
      rateBp: target.rateBp,
      amountCents: amount,
      status: "accrued",
      kind: "correction",
      reason,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.partnerCommissions.id });
  audit.record({
    section: "partners",
    action: "create",
    entityType: "partner_commission",
    entityId: inserted!.id,
    summaryRu: `Корректировка комиссии партнёру «${target.partnerName}» за заказ ${orderNumber(target.orderNumber)}: ${signedMoney(amount, "correction")}, итого по заказу ${formatMoney(total)}; причина: ${reason}`,
    diff: {
      after: {
        partnerId: target.partnerId,
        orderId: target.orderId,
        correctsId: target.id,
        amountCents: amount,
        orderTotalCents: total,
        reason,
        status: "accrued",
      },
    },
  });
  await recomputePartnerOverpayment(tx, audit, target.orderId, now);
  return { correctionId: inserted!.id, orderTotalCents: total };
}

export type TopUpOutcome =
  | {
      toppedUp: true;
      commissionId: string;
      amountCents: number;
      orderTotalCents: number;
      /** The order's first accrual, on money after a mark that had none (B-42e, owner's decision). */
      lateAccrual?: true;
    }
  | { toppedUp: false; reason: "no_partner" | "no_accrual" | "accrual_cancelled" | "already_covered" };

const NOT_TOPPED_UP_RU = {
  no_accrual: "при отметке «оплачено» комиссия не была начислена",
  accrual_cancelled: "комиссия по заказу отменена владельцем",
} as const;
/**
 * Skipped at the mark for any reason the day of the money can change (no money, a paused or prospect
 * partner, no terms, terms from a later day, a 0 % rate): the first accrual is checked again when money
 * arrives, on that day's partner, status and terms (the owner's decision of 22/12/2026, B-47 review).
 */
const CHECKED_AGAIN = new Set([
  "not_received",
  "zero_amount",
  "not_active",
  "no_terms",
  "terms_later",
  "zero_rate",
]);

/**
 * The commission on money that came after the owner marked the order paid by
 * hand (B-42e, docs/BACKEND.md §4.4): call in the transaction that booked the
 * payment, with the order row locked and the `system` row scope. Target =
 * `percentOf(min(received so far, final), rate)` at the rate copied on the
 * order's accrual; handled so far = the accrual plus every top-up, cancelled
 * ones included (corrections are the owner's and do not count). The
 * difference, when above zero, is one `top_up` row for `paymentId` (unique,
 * so the same payment never tops up twice), the accrual's partner and rate,
 * base = the payment. Under the order lock the accrual row is locked, so a
 * cancel of the accrual and a top-up never both pass (a cancel is refused while a top-up
 * counts). No accrual because the mark had no money or the partner's terms
 * gave nothing that day (`CHECKED_AGAIN`): the order's first accrual now, on
 * the partner, status and terms of the day this payment arrived (the owner's
 * decision of 22/12/2026). Only a cancelled accrual: nothing, journalled on
 * the order.
 */
export async function topUpPartnerCommission(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number; finalAmountCents: number },
  payment: { id: string; amountCents: number },
  receivedCents: number,
): Promise<TopUpOutcome> {
  const label = orderNumber(order.number);
  const [accrual] = await tx
    .select({
      id: schema.partnerCommissions.id,
      partnerId: schema.partnerCommissions.partnerId,
      rateBp: schema.partnerCommissions.rateBp,
      partnerName: schema.partners.name,
    })
    .from(schema.partnerCommissions)
    .innerJoin(schema.partners, eq(schema.partners.id, schema.partnerCommissions.partnerId))
    .where(
      and(
        eq(schema.partnerCommissions.orderId, order.id),
        eq(schema.partnerCommissions.kind, "accrual"),
        ne(schema.partnerCommissions.status, "cancelled"),
      ),
    )
    .for("update", { of: schema.partnerCommissions });
  if (!accrual) {
    // An accrual the owner cancelled is final. One cancelled with its payment (S1: a payment
    // cancelled as a mistake) is not: the order is then as if it had none.
    const [cancelled] = await tx
      .select({ partnerId: schema.partnerCommissions.partnerId, partnerName: schema.partners.name })
      .from(schema.partnerCommissions)
      .innerJoin(schema.partners, eq(schema.partners.id, schema.partnerCommissions.partnerId))
      .where(
        and(
          eq(schema.partnerCommissions.orderId, order.id),
          eq(schema.partnerCommissions.kind, "accrual"),
          isNull(schema.partnerCommissions.cancelledByPaymentId),
        ),
      )
      .limit(1);
    const [client] = cancelled
      ? [undefined]
      : await tx
          .select({ partnerId: schema.partners.id, partnerName: schema.partners.name })
          .from(schema.orders)
          .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
          .innerJoin(schema.partners, eq(schema.partners.id, schema.clients.partnerId))
          .where(and(eq(schema.orders.id, order.id), isNull(schema.partners.deletedAt)));
    const who = cancelled ?? client;
    if (!who) return { toppedUp: false, reason: "no_partner" };
    const reason = cancelled ? ("accrual_cancelled" as const) : ("no_accrual" as const);
    // Why the mark accrued nothing, as its journal entry recorded it (accruePartnerCommission).
    const [skip] = cancelled
      ? [undefined]
      : await tx
          .select({ reason: sql<string | null>`${schema.auditEvents.diff} -> 'after' ->> 'reason'` })
          .from(schema.auditEvents)
          .where(
            and(
              eq(schema.auditEvents.entityType, "order"),
              eq(schema.auditEvents.entityId, order.id),
              eq(schema.auditEvents.section, "partners"),
              // The mark's own entry, not an earlier late payment's.
              sql`${schema.auditEvents.diff} -> 'after' ? 'reason'`,
              sql`${schema.auditEvents.diff} -> 'after' ->> 'reason' not in ('no_accrual', 'accrual_cancelled')`,
            ),
          )
          .orderBy(desc(schema.auditEvents.seq))
          .limit(1);
    const markReason = skip?.reason ?? null;
    if (markReason !== null && CHECKED_AGAIN.has(markReason)) {
      // The owner's decision of 22/12/2026: a first accrual on the money that came, with the
      // partner, status and terms of the day it arrived (the payment's own time).
      const [paid] = await tx
        .select({ paidAt: schema.payments.paidAt })
        .from(schema.payments)
        .where(eq(schema.payments.id, payment.id));
      const late = await accruePartnerCommission(
        tx,
        audit,
        { ...order, paidAt: paid?.paidAt ?? new Date() },
        { paymentId: payment.id, paymentCents: payment.amountCents, markReason: markReason! },
      );
      if (late.accrued)
        return {
          toppedUp: true,
          commissionId: late.commissionId,
          amountCents: late.amountCents,
          orderTotalCents: late.amountCents,
          lateAccrual: true,
        };
      return { toppedUp: false, reason: late.reason === "no_partner" ? "no_partner" : "no_accrual" };
    }
    audit.record({
      section: "partners",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: `Доплата ${formatMoney(payment.amountCents)} по заказу ${label}, комиссия партнёру «${who.partnerName}» не доначислена: ${NOT_TOPPED_UP_RU[reason]}`,
      diff: {
        after: {
          partnerId: who.partnerId,
          reason,
          markReason,
          paymentId: payment.id,
          paymentCents: payment.amountCents,
          receivedCents,
          finalAmountCents: order.finalAmountCents,
        },
      },
    });
    return { toppedUp: false, reason };
  }

  const rows = await tx
    .select({
      kind: schema.partnerCommissions.kind,
      status: schema.partnerCommissions.status,
      amountCents: schema.partnerCommissions.amountCents,
      cancelledByPaymentId: schema.partnerCommissions.cancelledByPaymentId,
    })
    .from(schema.partnerCommissions)
    .where(eq(schema.partnerCommissions.orderId, order.id));
  // Handled: the live accrual and every top-up, the owner's cancelled ones included (they never
  // come back), but not a top-up cancelled with its payment (S1): the right payment earns it.
  const handled = sumCents(
    rows
      .filter(
        (r) =>
          (r.kind === "top_up" && r.cancelledByPaymentId === null) ||
          (r.kind === "accrual" && r.status !== "cancelled"),
      )
      .map((r) => r.amountCents),
  );
  const target = commissionCents(Math.min(receivedCents, order.finalAmountCents), accrual.rateBp);
  const amount = target - handled;
  if (amount <= 0) return { toppedUp: false, reason: "already_covered" };
  const [inserted] = await tx
    .insert(schema.partnerCommissions)
    .values({
      partnerId: accrual.partnerId,
      orderId: order.id,
      baseCents: payment.amountCents,
      rateBp: accrual.rateBp,
      amountCents: amount,
      status: "accrued",
      kind: "top_up",
      paymentId: payment.id,
    })
    .onConflictDoNothing()
    .returning({ id: schema.partnerCommissions.id });
  if (!inserted) return { toppedUp: false, reason: "already_covered" };
  const orderTotal =
    sumCents(rows.filter((r) => r.status !== "cancelled").map((r) => r.amountCents)) + amount;
  audit.record({
    section: "partners",
    action: "create",
    entityType: "partner_commission",
    entityId: inserted.id,
    summaryRu: `Доначислена комиссия партнёру «${accrual.partnerName}» за заказ ${label}: ${formatMoney(amount)} (${rateText(accrual.rateBp)} от доплаты ${formatMoney(payment.amountCents)}), итого по заказу ${formatMoney(orderTotal)}`,
    diff: {
      after: {
        partnerId: accrual.partnerId,
        orderId: order.id,
        accrualId: accrual.id,
        paymentId: payment.id,
        baseCents: payment.amountCents,
        rateBp: accrual.rateBp,
        amountCents: amount,
        receivedCents,
        finalAmountCents: order.finalAmountCents,
        orderTotalCents: orderTotal,
        status: "accrued",
      },
    },
  });
  return { toppedUp: true, commissionId: inserted.id, amountCents: amount, orderTotalCents: orderTotal };
}

export interface DroppedCommissions {
  /** Rows that were still accrued and are now cancelled with the payment. */
  cancelled: { id: string; kind: "accrual" | "correction" | "top_up"; amountCents: number }[];
  /**
   * The owner's corrections cancelled with an unpaid accrual (not a refund's automatic one,
   * which is cancelled too): the new accrual,
   * when the order is paid again, is the full amount, so the owner may enter
   * them again.
   */
  droppedCorrections: { id: string; amountCents: number }[];
  /** The owner's corrections kept: they apply to an accrual already paid, which stays. */
  keptCorrections: { id: string; amountCents: number }[];
  /** What the partner was already paid for the order: an overpayment the owner decides on (S1c). */
  paidCents: number;
  partnerId: string | null;
  partnerName: string | null;
}

/**
 * An order that is no longer paid (S1: a payment cancelled as a mistake)
 * keeps no unpaid commission. Accrued rows are cancelled with
 * `cancelled_by_payment_id` set (top-ups and corrections before the
 * accrual), each with a journal entry ending in `whyRu`:
 *
 * - when the order's accrual is unpaid, every accrued row goes, the owner's
 *   corrections with it; those are returned and said once on the order, so
 *   the owner can enter them again on the new accrual;
 * - when the accrual is already paid, it stays, and so do the owner's
 *   accrued corrections of it (they still apply to the paid accrual); its
 *   accrued top-ups go.
 *
 * What was already paid stays as it was and is returned, so the caller can
 * report it as an overpayment. Call with the order row locked `FOR UPDATE`
 * and the `system` row scope.
 */
export async function dropOrderCommissions(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  paymentId: string,
  whyRu: string,
  now: Date,
): Promise<DroppedCommissions> {
  const none: DroppedCommissions = {
    cancelled: [],
    droppedCorrections: [],
    keptCorrections: [],
    paidCents: 0,
    partnerId: null,
    partnerName: null,
  };
  const live = await liveRowsOf(tx, order.id);
  if (live.length === 0) return none;
  const rows = await tx
    .select({
      id: schema.partnerCommissions.id,
      kind: schema.partnerCommissions.kind,
      status: schema.partnerCommissions.status,
      amountCents: schema.partnerCommissions.amountCents,
      partnerId: schema.partnerCommissions.partnerId,
      refundId: schema.partnerCommissions.refundId,
      partnerName: schema.partners.name,
    })
    .from(schema.partnerCommissions)
    .innerJoin(schema.partners, eq(schema.partners.id, schema.partnerCommissions.partnerId))
    .where(
      and(
        inArray(
          schema.partnerCommissions.id,
          live.map((r) => r.id),
        ),
        // A line that withholds or gives back an overpayment belongs to that decision (S1c-2).
        isNull(schema.partnerCommissions.overpaymentId),
      ),
    )
    .orderBy(asc(schema.partnerCommissions.createdAt), asc(schema.partnerCommissions.id));
  if (rows.length === 0) return none;
  const label = orderNumber(order.number);
  const accrualPaid = rows.some((r) => r.kind === "accrual" && r.status === "paid");
  const keep = (r: (typeof rows)[number]) => accrualPaid && r.kind === "correction";
  // Corrections and top-ups first, the accrual last, as an owner's cancel must go.
  const accrued = rows
    .filter((r) => r.status === "accrued" && !keep(r))
    .sort((a, b) => Number(a.kind === "accrual") - Number(b.kind === "accrual"));
  const result: DroppedCommissions = {
    ...none,
    partnerId: rows[0].partnerId,
    partnerName: rows[0].partnerName,
  };
  for (const row of accrued) {
    const amountCents = Number(row.amountCents);
    await tx
      .update(schema.partnerCommissions)
      .set({ status: "cancelled", cancelledByPaymentId: paymentId, updatedAt: now })
      .where(eq(schema.partnerCommissions.id, row.id));
    audit.record({
      section: "partners",
      action: "update",
      entityType: "partner_commission",
      entityId: row.id,
      summaryRu: `${KIND_RU[row.kind]} партнёру «${row.partnerName}» за заказ ${label} (${signedMoney(amountCents, row.kind)}) отменена: ${whyRu}`,
      diff: {
        before: { status: "accrued" },
        after: { status: "cancelled", reason: whyRu, orderId: order.id, cancelledByPaymentId: paymentId },
      },
    });
    result.cancelled.push({ id: row.id, kind: row.kind, amountCents });
    // A refund's own correction (S1b-2b) is cancelled too, but it is not the owner's to enter
    // again: the new accrual is taken from the money and the amount as they are then.
    if (row.kind === "correction" && row.refundId === null)
      result.droppedCorrections.push({ id: row.id, amountCents });
  }
  result.keptCorrections = rows
    .filter((r) => r.status === "accrued" && keep(r))
    .map((r) => ({ id: r.id, amountCents: Number(r.amountCents) }));
  result.paidCents = sumCents(rows.filter((r) => r.status === "paid").map((r) => Number(r.amountCents)));
  if (result.droppedCorrections.length > 0)
    audit.record({
      section: "partners",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: `Заказ ${label}: корректировки комиссии партнёру «${result.partnerName}» сняты вместе с неоплаченной комиссией (${result.droppedCorrections
        .map((c) => signedMoney(c.amountCents, "correction"))
        .join(", ")}); после новой оплаты начисление будет полным, при необходимости внесите их снова`,
      diff: {
        after: {
          droppedCorrections: result.droppedCorrections,
          cancelledByPaymentId: paymentId,
        },
      },
    });
  return result;
}
