/**
 * Installer pay set up and paid out by the owner (B-47 finding B2, docs/BACKEND.md
 * §4.4 "Installer pay models and payouts"): the money path's missing half after
 * the accrual of B-24 (`./accrual.ts`).
 *
 * - **Pay model** (`setPayModel`): a person's percentage of each paid job
 *   (`pct_of_job`, 0,01–100 %) from a São Paulo day, today or later (at most a
 *   year ahead). A model never starts in the past: the accruals and the margins
 *   of orders already paid were counted with the model of their day, and a
 *   back-dated model would make the nightly margin disagree with the pay already
 *   accrued. For the same reason it never starts on a day on which the person
 *   already has pay accrued (an order paid earlier today): then it starts
 *   tomorrow (`IN_USE`). A second model on the same day replaces the first only
 *   while no accrual uses it (`IN_USE` otherwise). Monthly pay (`fixed`,
 *   `fixed_plus_bonus`) is payroll, Phase D.
 * - **Payout** (`payInstallerPayout`): the owner pays one person's month
 *   (`payouts` row, status `due`) at once, as the partner payout (B-42a): the
 *   amount the screen showed or `STALE` (an order paid meanwhile added to it),
 *   one ledger expense in `payouts` linked by `payout_id` (so it is never edited
 *   by hand), the method and the São Paulo day the money left; the payout is
 *   then `paid` and closed, so a later accrual of that month goes to the next
 *   month still due (`openPayout`).
 * - **Undo** (`undoInstallerPayout`): with a reason, the payout is `due` again
 *   and its expense is deleted (soft).
 * - **Orders without pay** (`unaccruedOrders`): paid orders on which an
 *   installer got no accrual because they had no pay model that day, so the
 *   owner sees them instead of losing them. What to do with them is the
 *   owner's decision (B-47 report); nothing is accrued for them here.
 *
 * Only the active owner writes (row security lets only the owner and the server
 * write pay models and payouts). Every write has its journal entry in the same
 * transaction (invariant 7). Locks: the payout row, then its ledger row, the
 * order the accrual uses too (an accrual locks the order, then the payout).
 */
import { and, asc, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { shareOfShare } from "@/lib/margin-engine";
import { rowScopeOf, setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { payModelTerms } from "@/server/margin/inputs";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import { recomputeOverpayments } from "@/server/payments/overpayments";
import { rebalanceUndonePayout } from "./withholdings";
import { combinedRateBp, dropOrderPay, loadPayoutRules, openPayout } from "./accrual";

export type PayoutErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID"
  | "IN_USE"
  | "NOT_DUE"
  | "STALE"
  | "NOTHING_TO_PAY"
  | "ALREADY_ACCRUED"
  | "NO_MODEL"
  | "MONTHLY_PAY"
  | "GIVEN_BACK_PAID"
  | "GIVEN_BACK_SHORT";

/** The pay model or payout cannot be changed as asked; nothing was written. */
export class PayoutError extends Error {
  readonly code: PayoutErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: PayoutErrorCode, message: string) {
    super(message);
    this.name = "PayoutError";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The earliest payout day a payout may name (as hand-typed ledger rows). */
export const EARLIEST_PAYOUT_DAY = "2020-01-01";
export const REASON_MIN = 5;
export const REASON_MAX = 300;
/** How far ahead a pay model may start. */
export const MAX_DAYS_AHEAD = 366;
/** Roles that may be on an order's installers and so get a pay model. */
const PAYABLE_ROLES = ["installer", "contractor"] as const;

const METHODS = ["pix", "cash", "card", "transfer"] as const;
export type PayoutMethod = (typeof METHODS)[number];
const METHOD_RU: Record<PayoutMethod, string> = {
  pix: "Pix",
  cash: "наличные",
  card: "карта",
  transfer: "перевод",
};

/** dd.mm.yyyy for the journal. */
const ruDay = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
/** 4000 → "40%", 3750 → "37,5%". */
const pct = (bp: number) => `${(bp / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 })}%`;

const isCalendarDay = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** `day` + `n` calendar days, `YYYY-MM-DD`. */
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** The active owner, with the owner's row scope set on `tx`. */
async function assertOwner(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new PayoutError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new PayoutError("FORBIDDEN", "Only the active owner sets pay models and pays installers");
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
}

const cleanReason = (reason: string) => {
  const clean = reason.replace(/\s+/g, " ").trim();
  if (clean.length < REASON_MIN || clean.length > REASON_MAX)
    throw new PayoutError("INVALID", `The reason takes ${REASON_MIN}–${REASON_MAX} characters`);
  return clean;
};

// ── Pay models ─────────────────────────────────────────────────────────────

export interface PayModelRequest {
  userId: string;
  /** Share of each paid job, in basis points (1–10000). */
  shareBp: number;
  /** São Paulo day from which it applies, `YYYY-MM-DD`: today or later. */
  effectiveFrom: string;
}

export interface SavedPayModel {
  payModelId: string;
  /** A model of the same day without accruals was replaced. */
  replaced: boolean;
}

/**
 * Sets a person's percentage of each paid job from a day. Refused: FORBIDDEN,
 * NOT_FOUND (no such active installer or contractor), INVALID (share outside
 * 0,01–100 %, a day in the past or more than a year ahead, or the same model
 * again), IN_USE (a model of that day already has accruals).
 */
export async function setPayModel(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: PayModelRequest,
  now: Date = new Date(),
): Promise<SavedPayModel> {
  await assertOwner(tx, actorId);
  const { shareBp, effectiveFrom } = request;
  if (!Number.isSafeInteger(shareBp) || shareBp < 1 || shareBp > 10_000)
    throw new PayoutError("INVALID", "The share is 0,01–100 %");
  const today = localDate(now);
  if (
    !isCalendarDay(effectiveFrom) ||
    effectiveFrom < today ||
    effectiveFrom > addDays(today, MAX_DAYS_AHEAD)
  )
    throw new PayoutError("INVALID", "A pay model starts today or on a later day, at most a year ahead");
  if (!UUID.test(request.userId)) throw new PayoutError("NOT_FOUND", "No such person");
  const [person] = await tx
    .select({
      id: schema.users.id,
      name: schema.users.name,
      role: schema.users.role,
      status: schema.users.status,
    })
    .from(schema.users)
    .where(eq(schema.users.id, request.userId));
  if (!person || person.status !== "active" || !(PAYABLE_ROLES as readonly string[]).includes(person.role))
    throw new PayoutError("NOT_FOUND", "No such active installer or contractor");

  // Two saves for one person run one after the other.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`cp:pay-model:${person.id}`}, 0))`);
  const [inForce] = await tx
    .select({
      id: schema.payModels.id,
      type: schema.payModels.type,
      params: schema.payModels.params,
      effectiveFrom: schema.payModels.effectiveFrom,
    })
    .from(schema.payModels)
    .where(and(eq(schema.payModels.userId, person.id), lte(schema.payModels.effectiveFrom, effectiveFrom)))
    .orderBy(desc(schema.payModels.effectiveFrom))
    .limit(1);
  const params = { share_bp: shareBp };
  const before =
    inForce === undefined
      ? null
      : { id: inForce.id, type: inForce.type, params: inForce.params, effectiveFrom: inForce.effectiveFrom };
  const sameAsBefore =
    inForce?.type === "pct_of_job" && (inForce.params as { share_bp?: unknown }).share_bp === shareBp;
  if (sameAsBefore) throw new PayoutError("INVALID", "This model is already in force on that day");

  // B-47 review: the nightly margin counts an order with the model in force on the day it was
  // paid. A model from a day on which this person already has pay accrued (by the model before)
  // would make the margin disagree with that pay (R$ 180,00 accrued, R$ 225,00 in the margin), so
  // it starts the next day at the earliest. The accrual reads the model under the same lock
  // (shared), so an order paid while this saves is accrued either before (and refuses this day)
  // or with this model.
  const [accruedFromThatDay] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.payoutAccruals)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.payoutAccruals.orderId))
    .where(
      and(
        eq(schema.payoutAccruals.userId, person.id),
        sql`(${schema.orders.paidAt} at time zone 'America/Sao_Paulo')::date >= ${effectiveFrom}::date`,
      ),
    );
  if ((accruedFromThatDay?.n ?? 0) > 0)
    throw new PayoutError(
      "IN_USE",
      "This person already has pay accrued on that day or later; the new model starts the next day",
    );

  let payModelId: string;
  let replaced = false;
  if (inForce && inForce.effectiveFrom === effectiveFrom) {
    const [used] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.payoutAccruals)
      .where(eq(schema.payoutAccruals.payModelId, inForce.id));
    if ((used?.n ?? 0) > 0)
      throw new PayoutError("IN_USE", "The model of that day is already used by accruals; pick another day");
    await tx
      .update(schema.payModels)
      .set({ type: "pct_of_job", params, createdBy: actorId })
      .where(eq(schema.payModels.id, inForce.id));
    payModelId = inForce.id;
    replaced = true;
  } else {
    const [inserted] = await tx
      .insert(schema.payModels)
      .values({ userId: person.id, type: "pct_of_job", params, effectiveFrom, createdBy: actorId })
      .returning({ id: schema.payModels.id });
    payModelId = inserted!.id;
  }
  const wasRu =
    before === null
      ? "модели не было"
      : before.type === "pct_of_job"
        ? `было ${pct(Number((before.params as { share_bp?: unknown }).share_bp))} с ${ruDay(before.effectiveFrom)}`
        : `была месячная оплата с ${ruDay(before.effectiveFrom)}`;
  audit.record({
    section: "finance",
    action: replaced ? "update" : "create",
    entityType: "pay_model",
    entityId: payModelId,
    summaryRu: `Модель оплаты ${person.name}: ${pct(shareBp)} от каждой работы с ${ruDay(effectiveFrom)} (${wasRu})`,
    diff: {
      before,
      after: { userId: person.id, type: "pct_of_job", params, effectiveFrom },
    },
  });
  return { payModelId, replaced };
}

// ── Payouts ────────────────────────────────────────────────────────────────

export interface InstallerPayoutRequest {
  payoutId: string;
  /** The amount the screen showed, in centavos. */
  expectedAmountCents: number;
  method: string;
  /** São Paulo day the money left, `YYYY-MM-DD`. */
  paidOn: string;
}

export interface PaidInstallerPayout {
  ledgerEntryId: string;
  amountCents: number;
}

/**
 * Pays one person's month with one ledger expense. Refused: FORBIDDEN,
 * INVALID (method, day, amount), NOT_FOUND, NOT_DUE (already paid), STALE
 * (another amount than the screen showed), NOTHING_TO_PAY (R$ 0,00).
 */
export async function payInstallerPayout(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: InstallerPayoutRequest,
  now: Date = new Date(),
): Promise<PaidInstallerPayout> {
  await assertOwner(tx, actorId);
  if (!(METHODS as readonly string[]).includes(request.method))
    throw new PayoutError("INVALID", "Unknown payment method");
  const method = request.method as PayoutMethod;
  if (
    !isCalendarDay(request.paidOn) ||
    request.paidOn < EARLIEST_PAYOUT_DAY ||
    request.paidOn > localDate(now)
  )
    throw new PayoutError("INVALID", "The payout day must be a real day, not in the future");
  if (!Number.isSafeInteger(request.expectedAmountCents) || request.expectedAmountCents < 0)
    throw new PayoutError("INVALID", "The amount is not a number of centavos");
  if (!UUID.test(request.payoutId)) throw new PayoutError("NOT_FOUND", "No such payout");

  const [payout] = await tx
    .select({
      id: schema.payouts.id,
      userId: schema.payouts.userId,
      periodStart: schema.payouts.periodStart,
      periodEnd: schema.payouts.periodEnd,
      amountCents: schema.payouts.amountCents,
      status: schema.payouts.status,
    })
    .from(schema.payouts)
    .where(eq(schema.payouts.id, request.payoutId))
    .for("update");
  if (!payout) throw new PayoutError("NOT_FOUND", "No such payout");
  if (payout.status !== "due") throw new PayoutError("NOT_DUE", "This payout was already paid");
  const amount = Number(payout.amountCents);
  if (amount !== request.expectedAmountCents)
    throw new PayoutError("STALE", "The payout's amount changed since the page was loaded");
  if (amount <= 0) throw new PayoutError("NOTHING_TO_PAY", "This payout is R$ 0,00");

  const [person] = await tx
    .select({ name: schema.users.name })
    .from(schema.users)
    .where(eq(schema.users.id, payout.userId));
  // The P&L city: the orders' own when they share one, else none.
  const cities = await tx
    .selectDistinct({ cityId: schema.orders.cityId })
    .from(schema.payoutAccruals)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.payoutAccruals.orderId))
    .where(eq(schema.payoutAccruals.payoutId, payout.id));
  const cityId = cities.length === 1 ? cities[0]!.cityId : null;
  const period = `${ruDay(String(payout.periodStart))} – ${ruDay(String(payout.periodEnd))}`;
  const name = person?.name ?? "—";
  const description = `Выплата мастеру ${name}: ${period}`;

  const [entry] = await tx
    .insert(schema.ledgerEntries)
    .values({
      type: "expense",
      category: "payouts",
      amountCents: amount,
      date: request.paidOn,
      method,
      description,
      payoutId: payout.id,
      personId: payout.userId,
      cityId,
      createdBy: actorId,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.ledgerEntries.id });
  await tx
    .update(schema.payouts)
    .set({ status: "paid", paidAt: now, method, updatedAt: now })
    .where(eq(schema.payouts.id, payout.id));

  audit.record({
    section: "finance",
    action: "update",
    entityType: "payout",
    entityId: payout.id,
    summaryRu: `Выплачено ${name} за ${period}: ${formatMoney(amount)} (${METHOD_RU[method]}, ${ruDay(request.paidOn)})`,
    diff: {
      before: { status: "due" },
      after: {
        status: "paid",
        amountCents: amount,
        method,
        paidOn: request.paidOn,
        ledgerEntryId: entry!.id,
      },
    },
  });
  audit.record({
    section: "finance",
    action: "create",
    entityType: "ledger_entry",
    entityId: entry!.id,
    summaryRu: `Расход ${formatMoney(amount)} от ${ruDay(request.paidOn)} (выплаты: ${name})`,
    diff: {
      after: {
        type: "expense",
        category: "payouts",
        amountCents: amount,
        date: request.paidOn,
        method,
        payoutId: payout.id,
      },
    },
  });
  return { ledgerEntryId: entry!.id, amountCents: amount };
}

/**
 * Undoes a payout recorded by mistake (owner only, with a reason of 5–300
 * characters): the payout is `due` again (no `paid_at` or method) and its
 * ledger expense is soft-deleted, both journalled. Refused: NOT_FOUND, NOT_DUE
 * (it is not paid).
 */
export async function undoInstallerPayout(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: { payoutId: string; reason: string },
  now: Date = new Date(),
): Promise<{ amountCents: number }> {
  await assertOwner(tx, actorId);
  const reason = cleanReason(request.reason);
  if (!UUID.test(request.payoutId)) throw new PayoutError("NOT_FOUND", "No such payout");
  // The orders of its accruals first (the money path's first lock), then the payout.
  const held = await tx
    .selectDistinct({ orderId: schema.payoutAccruals.orderId })
    .from(schema.payoutAccruals)
    .where(eq(schema.payoutAccruals.payoutId, request.payoutId));
  const orders = held.length
    ? await tx
        .select({ id: schema.orders.id, number: schema.orders.number, status: schema.orders.status })
        .from(schema.orders)
        .where(
          inArray(
            schema.orders.id,
            held.map((h) => h.orderId),
          ),
        )
        .orderBy(schema.orders.id)
        .for("update")
    : [];
  const [payout] = await tx
    .select({
      id: schema.payouts.id,
      userId: schema.payouts.userId,
      periodStart: schema.payouts.periodStart,
      periodEnd: schema.payouts.periodEnd,
      amountCents: schema.payouts.amountCents,
      status: schema.payouts.status,
      method: schema.payouts.method,
    })
    .from(schema.payouts)
    .where(eq(schema.payouts.id, request.payoutId))
    .for("update");
  if (!payout) throw new PayoutError("NOT_FOUND", "No such payout");
  if (payout.status !== "paid") throw new PayoutError("NOT_DUE", "This payout is not paid");
  const [entry] = await tx
    .select({
      id: schema.ledgerEntries.id,
      amountCents: schema.ledgerEntries.amountCents,
      date: schema.ledgerEntries.date,
    })
    .from(schema.ledgerEntries)
    .where(and(eq(schema.ledgerEntries.payoutId, payout.id), isNull(schema.ledgerEntries.deletedAt)))
    .for("update");

  await tx
    .update(schema.payouts)
    .set({ status: "due", paidAt: null, method: null, updatedAt: now })
    .where(eq(schema.payouts.id, payout.id));
  // S1c-3: a withholding on this payout that was given back on another payout meanwhile moves to
  // where the give-back stands (or the undo is refused), so the lines on a due payout keep adding
  // up to what stays withheld there.
  await setRowScope(tx, systemScope);
  const lines = await rebalanceUndonePayout(
    tx,
    audit,
    { id: payout.id, userId: payout.userId, name: "" },
    now,
  );
  if (lines === "given_back_paid")
    throw new PayoutError(
      "GIVEN_BACK_PAID",
      "A withholding on this payout was given back on a later payout already paid; undo that one first",
    );
  if (lines === "given_back_short")
    throw new PayoutError(
      "GIVEN_BACK_SHORT",
      "A withholding on this payout was given back on a later payout that no longer holds it",
    );
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
  if (entry)
    await tx
      .update(schema.ledgerEntries)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(schema.ledgerEntries.id, entry.id));

  const [person] = await tx
    .select({ name: schema.users.name })
    .from(schema.users)
    .where(eq(schema.users.id, payout.userId));
  const period = `${ruDay(String(payout.periodStart))} – ${ruDay(String(payout.periodEnd))}`;
  const amount = Number(payout.amountCents);
  audit.record({
    section: "finance",
    action: "update",
    entityType: "payout",
    entityId: payout.id,
    summaryRu: `Выплата ${person?.name ?? "—"} за ${period} (${formatMoney(amount)}) отменена; причина: ${reason}`,
    diff: {
      before: { status: "paid", method: payout.method, ledgerEntryId: entry?.id ?? null },
      after: { status: "due", reason },
    },
  });
  if (entry)
    audit.record({
      section: "finance",
      action: "delete",
      entityType: "ledger_entry",
      entityId: entry.id,
      summaryRu: `Расход ${formatMoney(Number(entry.amountCents))} от ${ruDay(String(entry.date))} удалён: выплата мастеру отменена`,
      diff: {
        before: { amountCents: Number(entry.amountCents), date: entry.date, deleted: false },
        after: { deleted: true, reason },
      },
    });
  // S1c-3: the pay of an order that is no longer paid does not become payable again. It leaves the
  // payout as for an unpaid order (giving back first any withholding the payout can no longer
  // hold), and the order's overpayments are worked out again: what was paid for it is less now.
  const unpaid = orders.filter((o) => o.status !== "paid");
  if (unpaid.length > 0) {
    await setRowScope(tx, systemScope);
    for (const order of unpaid) {
      await dropOrderPay(tx, audit, order, "выплата отменена, а заказ не оплачен");
      await recomputeOverpayments(tx, audit, order, now);
    }
  }
  return { amountCents: amount };
}

// ── Paid orders without pay ────────────────────────────────────────────────

export interface UnaccruedOrder {
  orderId: string;
  orderNumber: string;
  /** São Paulo day the order was paid. */
  paidOn: string;
  finalAmountCents: number;
  userId: string;
  name: string;
  /** The person's share of the order, in basis points. */
  orderShareBp: number;
  /** The first pay model the person got after that day, if any. */
  firstModelFrom: string | null;
  /** Its share of each job, when it is a percentage (the one «Начислить» uses). */
  firstModelShareBp: number | null;
  /** What «Начислить» would accrue with it, or null without a percentage model. */
  amountCents: number | null;
}

/**
 * Paid orders on which an installer got no accrual because no pay model was in
 * force when the order was paid (the B-24 journal entry says so too), including
 * a model saved later the same day. Monthly pay (`fixed`, `fixed_plus_bonus`)
 * in force that day is left out: it is payroll. Read as
 * the owner (row security gives no one else pay models). Newest first.
 */
export async function unaccruedOrders(tx: DbExecutor): Promise<UnaccruedOrder[]> {
  const rows = await tx
    .select({
      orderId: schema.orders.id,
      number: schema.orders.number,
      paidAt: schema.orders.paidAt,
      finalAmountCents: schema.orders.finalAmountCents,
      userId: schema.orderInstallers.userId,
      name: schema.users.name,
      orderShareBp: schema.orderInstallers.shareBp,
    })
    .from(schema.orders)
    .innerJoin(schema.orderInstallers, eq(schema.orderInstallers.orderId, schema.orders.id))
    .innerJoin(schema.users, eq(schema.users.id, schema.orderInstallers.userId))
    .leftJoin(
      schema.payoutAccruals,
      and(
        eq(schema.payoutAccruals.orderId, schema.orders.id),
        eq(schema.payoutAccruals.userId, schema.orderInstallers.userId),
      ),
    )
    .where(
      and(
        eq(schema.orders.status, "paid"),
        isNull(schema.orders.deletedAt),
        isNull(schema.payoutAccruals.id),
        sql`${schema.orders.paidAt} is not null`,
        sql`coalesce(${schema.orders.finalAmountCents}, 0) > 0`,
      ),
    )
    .orderBy(desc(schema.orders.paidAt), asc(schema.users.name));
  if (rows.length === 0) return [];
  const models = await tx
    .select({
      userId: schema.payModels.userId,
      type: schema.payModels.type,
      params: schema.payModels.params,
      effectiveFrom: schema.payModels.effectiveFrom,
    })
    .from(schema.payModels)
    .where(inArray(schema.payModels.userId, [...new Set(rows.map((r) => r.userId))]))
    .orderBy(asc(schema.payModels.effectiveFrom));
  return rows.flatMap((r) => {
    const paidOn = localDate(r.paidAt!);
    const mine = models.filter((m) => m.userId === r.userId);
    // Monthly pay in force that day is payroll, not per order. A percentage in force that day
    // with no accrual was saved after the order was paid (the same day).
    const inForce = mine.filter((m) => m.effectiveFrom <= paidOn).at(-1);
    if (inForce && inForce.type !== "pct_of_job") return [];
    const first = inForce ?? mine.find((m) => m.effectiveFrom > paidOn);
    const terms = first ? payModelTerms(first.type, first.params) : null;
    const shareBp = terms?.type === "pct_of_job" ? terms.shareBp : null;
    return [
      {
        orderId: r.orderId,
        orderNumber: orderNumber(r.number),
        paidOn,
        finalAmountCents: r.finalAmountCents!,
        userId: r.userId,
        name: r.name,
        orderShareBp: r.orderShareBp,
        firstModelFrom: first?.effectiveFrom ?? null,
        firstModelShareBp: shareBp,
        amountCents: shareBp === null ? null : shareOfShare(r.finalAmountCents!, shareBp, r.orderShareBp),
      },
    ];
  });
}

// ── Late accrual by the owner (the owner's decision of 22/12/2026) ───────

export interface LateAccrualRequest {
  orderId: string;
  userId: string;
  /** The amount the screen showed, in centavos: another is STALE. */
  expectedAmountCents: number;
}

export interface LateAccrual {
  accrualId: string;
  payoutId: string;
  amountCents: number;
}

/**
 * Accrues one installer's pay for one paid order that got none because the
 * person had no pay model when it was paid (`unaccruedOrders`), at the
 * owner's press of «Начислить», one order at a time (the owner's decision of
 * 22/12/2026: never automatic, so pay already handed over in cash is not paid
 * twice). Active owner only. The share is the person's first percentage model
 * after the paid day (or the one saved later that same day), the amount the
 * same `shareOfShare` as any accrual, into the person's payout of the current
 * month still due (`openPayout`), journalled as late. The writes run as the
 * server, as the accrual does. Locks: the order, the person's pay-model lock
 * (shared, as the accrual), then the payout. Refused: FORBIDDEN, NOT_FOUND (no
 * such paid order or person on it), ALREADY_ACCRUED, NO_MODEL (no model after
 * that day), MONTHLY_PAY (the model is monthly pay: payroll), STALE (another
 * amount than the screen showed).
 */
export async function accrueLateInstallerPay(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: LateAccrualRequest,
  now: Date = new Date(),
): Promise<LateAccrual> {
  await assertOwner(tx, actorId);
  if (!UUID.test(request.orderId) || !UUID.test(request.userId))
    throw new PayoutError("NOT_FOUND", "No such order or person");
  if (!Number.isSafeInteger(request.expectedAmountCents) || request.expectedAmountCents <= 0)
    throw new PayoutError("INVALID", "The amount is not a number of centavos");
  // Payout rows and accruals are written by the server's own role, as the accrual of B-24 does.
  await setRowScope(tx, systemScope);

  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      finalAmountCents: schema.orders.finalAmountCents,
      paidAt: schema.orders.paidAt,
    })
    .from(schema.orders)
    .where(and(eq(schema.orders.id, request.orderId), isNull(schema.orders.deletedAt)))
    .for("update");
  if (!order || order.status !== "paid" || !order.paidAt || (order.finalAmountCents ?? 0) <= 0)
    throw new PayoutError("NOT_FOUND", "No such paid order");
  const [person] = await tx
    .select({
      shareBp: schema.orderInstallers.shareBp,
      name: schema.users.name,
    })
    .from(schema.orderInstallers)
    .innerJoin(schema.users, eq(schema.users.id, schema.orderInstallers.userId))
    .where(
      and(eq(schema.orderInstallers.orderId, order.id), eq(schema.orderInstallers.userId, request.userId)),
    );
  if (!person) throw new PayoutError("NOT_FOUND", "This person is not on the order");

  await tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtextextended(${`cp:pay-model:${request.userId}`}, 0))`,
  );
  const [done] = await tx
    .select({ id: schema.payoutAccruals.id })
    .from(schema.payoutAccruals)
    .where(
      and(eq(schema.payoutAccruals.orderId, order.id), eq(schema.payoutAccruals.userId, request.userId)),
    );
  if (done) throw new PayoutError("ALREADY_ACCRUED", "This person's pay for the order is accrued already");

  const paidOn = localDate(order.paidAt);
  const models = await tx
    .select({
      id: schema.payModels.id,
      type: schema.payModels.type,
      params: schema.payModels.params,
      effectiveFrom: schema.payModels.effectiveFrom,
    })
    .from(schema.payModels)
    .where(eq(schema.payModels.userId, request.userId))
    .orderBy(asc(schema.payModels.effectiveFrom));
  const inForce = models.filter((m) => m.effectiveFrom <= paidOn).at(-1);
  const model = inForce ?? models.find((m) => m.effectiveFrom > paidOn);
  if (!model) throw new PayoutError("NO_MODEL", "The person has no pay model yet");
  const terms = payModelTerms(model.type, model.params);
  if (terms.type !== "pct_of_job") throw new PayoutError("MONTHLY_PAY", "Monthly pay is payroll");

  const baseCents = order.finalAmountCents!;
  const amountCents = shareOfShare(baseCents, terms.shareBp, person.shareBp);
  if (amountCents !== request.expectedAmountCents)
    throw new PayoutError("STALE", "The amount changed since the page was loaded");
  const rateBp = combinedRateBp(terms.shareBp, person.shareBp);
  const rules = await loadPayoutRules(tx, now);
  const payout = await openPayout(
    tx,
    audit,
    { id: request.userId, name: person.name },
    localDate(now),
    rules,
  );

  const [accrual] = await tx
    .insert(schema.payoutAccruals)
    .values({
      payoutId: payout.id,
      orderId: order.id,
      userId: request.userId,
      payModelId: model.id,
      baseCents,
      rateBp,
      amountCents,
    })
    .onConflictDoNothing()
    .returning({ id: schema.payoutAccruals.id });
  if (!accrual)
    throw new PayoutError("ALREADY_ACCRUED", "This person's pay for the order is accrued already");
  await tx
    .update(schema.payouts)
    .set({ amountCents: sql`${schema.payouts.amountCents} + ${amountCents}`, updatedAt: now })
    .where(eq(schema.payouts.id, payout.id));
  audit.record({
    section: "finance",
    action: "create",
    entityType: "payout_accrual",
    entityId: accrual.id,
    summaryRu: `Начислено позднее ${formatMoney(amountCents)} для ${person.name} за заказ ${orderNumber(order.number)}, оплаченный ${ruDay(paidOn)} до модели оплаты (${pct(terms.shareBp)} по модели с ${ruDay(model.effectiveFrom)}, от ${formatMoney(baseCents)}, доля в заказе ${pct(person.shareBp)}); в выплату с ${ruDay(payout.periodStart)}`,
    diff: {
      after: {
        late: true,
        orderId: order.id,
        userId: request.userId,
        payoutId: payout.id,
        periodStart: payout.periodStart,
        payModelId: model.id,
        modelFrom: model.effectiveFrom,
        paidOn,
        baseCents,
        modelShareBp: terms.shareBp,
        orderShareBp: person.shareBp,
        rateBp,
        amountCents,
        payoutCentsBefore: payout.amountCents,
        payoutCentsAfter: payout.amountCents + amountCents,
      },
    },
  });
  return { accrualId: accrual.id, payoutId: payout.id, amountCents };
}
