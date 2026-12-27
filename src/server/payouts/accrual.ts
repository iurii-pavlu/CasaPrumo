/**
 * Installer payout accrual of a paid order (B-24, docs/BACKEND.md §4.4
 * "installer payout accrual", ADR 0006 `payout_accruals`).
 *
 * When an order turns paid (the Pix webhook, or the installer's Finish of an
 * order paid in full by advances), every installer on the order
 * (`order_installers`) whose pay model in force on the São Paulo day of the
 * order's `paid_at` is `pct_of_job` gets one accrual:
 *
 *   amount = final_amount_cents × model share_bp × order share_bp / 10000²
 *
 * rounded once, half away from zero: the same figure the margin counts as
 * installer pay (`shareOfShare`, B-19a), so pay and margin never disagree.
 * `rate_bp` keeps the combined rate for the screens, rounded half up; the
 * amount is never recomputed from it.
 *
 * The accrual goes to the person's payout of the São Paulo month of `paid_at`,
 * or of the last finished visit when that came later (an order paid in full by
 * advances before the work) (`payouts`, one per person and month, due on `payouts.rules` → `payDay` of
 * the next month, default the 5th, as the Finance demo). A month already paid
 * out is closed: the accrual then goes to the next month that is still due.
 * The payout row is locked while its amount grows, so two orders paid at once
 * add up one after the other.
 *
 * `fixed` and `fixed_plus_bonus` are monthly pay (salary, a bonus above a
 * number of orders in the month): payroll, Phase D. They get no per-order
 * accrual here; the result names them, and so does the order's journal entry.
 *
 * Idempotent: one accrual per order and installer (unique index), so a
 * replayed webhook or a second Finish never pays twice. Runs inside the
 * paying transaction with the order row locked, as the server (`system`).
 */
import { and, desc, eq, isNull, lte, max, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { shareOfShare } from "@/lib/margin-engine";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { payModelTerms } from "@/server/margin/inputs";
import { settingAt } from "@/server/quotes/rules";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import { releaseWithholdings } from "./withholdings";

/** `settings.key`: `{ payDay }`, the day of the next month a month's payout is due. */
export const PAYOUT_RULES_KEY = "payouts.rules";

export interface PayoutRules {
  /** Day of the month after the period (1–28), default 5. */
  payDay: number;
}

export const defaultPayoutRules: Readonly<PayoutRules> = { payDay: 5 };

export const payoutRulesValue = z.object({ payDay: z.int().min(1).max(28) }).strict();

/** Months a closed (paid) period may push an accrual forward before it stops. */
const MAX_MONTHS_FORWARD = 24;

export type AccrualErrorCode = "SETTINGS_INVALID" | "NO_OPEN_PAYOUT";

/** The order cannot be accrued; the paying transaction is rolled back with it. */
export class AccrualError extends Error {
  readonly code: AccrualErrorCode;
  readonly details: Record<string, unknown>;
  // No parameter properties: plain Node (seed, worker) strips types but does not transform them.
  constructor(code: AccrualErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "AccrualError";
    this.code = code;
    this.details = details;
  }
}

/** Rules in force at `at`; a stored value that does not parse stops the accrual (and the payment). */
export async function loadPayoutRules(db: DbExecutor, at: Date): Promise<PayoutRules> {
  const value = await settingAt(db, PAYOUT_RULES_KEY, at);
  if (value === undefined) return defaultPayoutRules;
  const parsed = payoutRulesValue.safeParse(value);
  if (!parsed.success)
    throw new AccrualError("SETTINGS_INVALID", `Setting "${PAYOUT_RULES_KEY}" is not valid`, {
      key: PAYOUT_RULES_KEY,
    });
  return parsed.data;
}

/** The pay period of a São Paulo date: its calendar month, and the pay day of the next one. */
export function payoutPeriodOf(
  day: string,
  rules: PayoutRules,
  monthsForward = 0,
): { periodStart: string; periodEnd: string; dueOn: string } {
  const [y, m] = day.split("-").map(Number);
  const index = y * 12 + (m - 1) + monthsForward;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const next = index + 1;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    periodStart: `${year}-${pad(month)}-01`,
    periodEnd: `${year}-${pad(month)}-${pad(lastDay)}`,
    dueOn: `${Math.floor(next / 12)}-${pad((next % 12) + 1)}-${pad(rules.payDay)}`,
  };
}

/** Combined rate of a model share and an order share, rounded half up (for display only). */
export function combinedRateBp(modelBp: number, orderBp: number): number {
  return Math.floor((modelBp * orderBp + 5_000) / 10_000);
}

export interface AccrualLine {
  userId: string;
  name: string;
  payoutId: string;
  amountCents: number;
  rateBp: number;
}

export type AccrualSkipReason =
  /** No pay model in force that day: nothing is known to pay. */
  | "no_pay_model"
  /** `fixed` or `fixed_plus_bonus`: monthly payroll (Phase D), no per-order accrual. */
  | "monthly_pay"
  /** Accrued before (a replay): left as it is. */
  | "already_accrued";

export interface AccrualResult {
  accrued: AccrualLine[];
  skipped: { userId: string; name: string; reason: AccrualSkipReason }[];
  /** The order has no installer on `order_installers`. */
  noInstallers: boolean;
}

interface PaidOrder {
  id: string;
  number: number;
  finalAmountCents: number | null;
  paidAt: Date | null;
}

/**
 * The person's payout row for the period of `day`, created when missing,
 * locked (`FOR UPDATE`); a paid one is closed, so the next due month is used.
 */
export async function openPayout(
  tx: DbExecutor,
  audit: AuditRecorder,
  person: { id: string; name: string },
  day: string,
  rules: PayoutRules,
): Promise<{ id: string; amountCents: number; periodStart: string }> {
  for (let forward = 0; forward <= MAX_MONTHS_FORWARD; forward += 1) {
    const period = payoutPeriodOf(day, rules, forward);
    const created = await tx
      .insert(schema.payouts)
      .values({ userId: person.id, ...period, amountCents: 0, status: "due" })
      .onConflictDoNothing({ target: [schema.payouts.userId, schema.payouts.periodStart] })
      .returning({ id: schema.payouts.id });
    if (created[0])
      audit.record({
        section: "finance",
        action: "create",
        entityType: "payout",
        entityId: created[0].id,
        summaryRu: `Открыта выплата ${person.name} за период ${period.periodStart} – ${period.periodEnd}, срок ${period.dueOn}`,
        diff: { after: { userId: person.id, ...period, amountCents: 0, status: "due" } },
      });
    const [row] = await tx
      .select({
        id: schema.payouts.id,
        status: schema.payouts.status,
        amountCents: schema.payouts.amountCents,
        periodStart: schema.payouts.periodStart,
      })
      .from(schema.payouts)
      .where(and(eq(schema.payouts.userId, person.id), eq(schema.payouts.periodStart, period.periodStart)))
      .for("update");
    if (row && row.status === "due")
      return { id: row.id, amountCents: Number(row.amountCents), periodStart: String(row.periodStart) };
  }
  throw new AccrualError("NO_OPEN_PAYOUT", "Every payout period ahead is paid already", {
    userId: person.id,
  });
}

/**
 * Accrues the installers' pay of an order that has just turned paid. Call
 * inside the paying transaction, with the order row locked and the `system`
 * row scope. Writes one journal entry per accrual (and per payout opened).
 * Throws AccrualError (a broken setting); then the payment is not booked
 * either, and the bank's retry or the reconcile job books it again.
 */
export async function accrueOrderPayouts(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: PaidOrder,
): Promise<AccrualResult> {
  const result: AccrualResult = { accrued: [], skipped: [], noInstallers: false };
  if (!order.paidAt || order.finalAmountCents === null || order.finalAmountCents <= 0) return result;
  const baseCents = order.finalAmountCents;
  // Pay models (and so the amount) are those in force on the day the order was paid, as the
  // margin counts them.
  const day = localDate(order.paidAt);
  // The payout month is the month the order was both paid and done. Paid by a Pix, the work was
  // finished before the money came (Finish issues the QR): the month of `paid_at`. Paid in full by
  // advances, `paid_at` is the last advance's day, maybe weeks before the work: the month the last
  // visit was finished, so a job done in December never lands in November's payout, which the
  // owner may already have paid.
  const [work] = await tx
    .select({ finishedAt: max(schema.jobs.finishedAt) })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.orderId, order.id), isNull(schema.jobs.deletedAt)));
  const periodDay =
    work?.finishedAt && work.finishedAt.getTime() > order.paidAt.getTime() ? localDate(work.finishedAt) : day;

  const people = await tx
    .select({
      userId: schema.orderInstallers.userId,
      shareBp: schema.orderInstallers.shareBp,
      name: schema.users.name,
    })
    .from(schema.orderInstallers)
    .innerJoin(schema.users, eq(schema.users.id, schema.orderInstallers.userId))
    .where(eq(schema.orderInstallers.orderId, order.id))
    .orderBy(schema.orderInstallers.userId);
  if (people.length === 0) return { ...result, noInstallers: true };

  const done = await tx
    .select({ userId: schema.payoutAccruals.userId })
    .from(schema.payoutAccruals)
    .where(eq(schema.payoutAccruals.orderId, order.id));
  const accruedBefore = new Set(done.map((d) => d.userId));

  let rules: PayoutRules | null = null;
  const label = orderNumber(order.number);
  for (const person of people) {
    if (accruedBefore.has(person.userId)) {
      result.skipped.push({ userId: person.userId, name: person.name, reason: "already_accrued" });
      continue;
    }
    // Shared with other accruals, exclusive with `setPayModel` of this person (B-47 review): a
    // model saved for today while this order is paid is either seen here or refused there.
    await tx.execute(
      sql`select pg_advisory_xact_lock_shared(hashtextextended(${`cp:pay-model:${person.userId}`}, 0))`,
    );
    const [model] = await tx
      .select({ id: schema.payModels.id, type: schema.payModels.type, params: schema.payModels.params })
      .from(schema.payModels)
      .where(and(eq(schema.payModels.userId, person.userId), lte(schema.payModels.effectiveFrom, day)))
      .orderBy(desc(schema.payModels.effectiveFrom))
      .limit(1);
    if (!model) {
      result.skipped.push({ userId: person.userId, name: person.name, reason: "no_pay_model" });
      continue;
    }
    const terms = payModelTerms(model.type, model.params);
    if (terms.type !== "pct_of_job") {
      result.skipped.push({ userId: person.userId, name: person.name, reason: "monthly_pay" });
      continue;
    }

    rules ??= await loadPayoutRules(tx, order.paidAt);
    const amountCents = shareOfShare(baseCents, terms.shareBp, person.shareBp);
    const rateBp = combinedRateBp(terms.shareBp, person.shareBp);
    const payout = await openPayout(tx, audit, { id: person.userId, name: person.name }, periodDay, rules);

    const [accrual] = await tx
      .insert(schema.payoutAccruals)
      .values({
        payoutId: payout.id,
        orderId: order.id,
        userId: person.userId,
        payModelId: model.id,
        baseCents,
        rateBp,
        amountCents,
      })
      .returning({ id: schema.payoutAccruals.id });
    await tx
      .update(schema.payouts)
      .set({ amountCents: sql`${schema.payouts.amountCents} + ${amountCents}`, updatedAt: new Date() })
      .where(eq(schema.payouts.id, payout.id));
    const share = (bp: number) => `${(bp / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 })}%`;
    audit.record({
      section: "finance",
      action: "create",
      entityType: "payout_accrual",
      entityId: accrual.id,
      summaryRu: `Начислено ${formatMoney(amountCents)} для ${person.name} за заказ ${label} (${share(terms.shareBp)} от ${formatMoney(baseCents)}, доля в заказе ${share(person.shareBp)})`,
      diff: {
        after: {
          orderId: order.id,
          userId: person.userId,
          payoutId: payout.id,
          periodStart: payout.periodStart,
          payModelId: model.id,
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
    result.accrued.push({
      userId: person.userId,
      name: person.name,
      payoutId: payout.id,
      amountCents,
      rateBp,
    });
  }
  return result;
}

export interface DroppedPay {
  /** Accruals removed from a payout that is still due. */
  removed: { userId: string; name: string; payoutId: string; amountCents: number }[];
  /** Accruals whose payout is already paid: kept, an overpayment the owner decides on (S1c). */
  paid: { userId: string; name: string; payoutId: string; amountCents: number }[];
}

/**
 * An order that is no longer paid (S1: a payment cancelled as a mistake)
 * keeps no unpaid installer pay. Each accrual whose payout is still `due` is
 * removed and the payout's amount lowered by it (the payout rows locked
 * person by person in user-id order, as an accrual locks them), with a journal entry ending in `whyRu`
 * that keeps the accrual's figures. An accrual in a paid payout stays as it
 * is and is returned, so the caller can report it as an overpayment; when the
 * order is paid again, `accrueOrderPayouts` sees it and accrues nothing twice.
 * Call with the order row locked `FOR UPDATE` and the `system` row scope.
 */
export async function dropOrderPay(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  whyRu: string,
): Promise<DroppedPay> {
  const result: DroppedPay = { removed: [], paid: [] };
  const rows = await tx
    .select({
      id: schema.payoutAccruals.id,
      payoutId: schema.payoutAccruals.payoutId,
      userId: schema.payoutAccruals.userId,
      payModelId: schema.payoutAccruals.payModelId,
      baseCents: schema.payoutAccruals.baseCents,
      rateBp: schema.payoutAccruals.rateBp,
      amountCents: schema.payoutAccruals.amountCents,
      name: schema.users.name,
    })
    .from(schema.payoutAccruals)
    .innerJoin(schema.users, eq(schema.users.id, schema.payoutAccruals.userId))
    .where(eq(schema.payoutAccruals.orderId, order.id))
    // Person by person, as `accrueOrderPayouts` locks their payouts: two orders of the same
    // installers never wait on each other's payout rows in opposite order.
    .orderBy(schema.payoutAccruals.userId, schema.payoutAccruals.payoutId);
  const label = orderNumber(order.number);
  for (const row of rows) {
    const amountCents = Number(row.amountCents);
    const [payout] = await tx
      .select({ status: schema.payouts.status, amountCents: schema.payouts.amountCents })
      .from(schema.payouts)
      .where(eq(schema.payouts.id, row.payoutId))
      .for("update");
    const entry = { userId: row.userId, name: row.name, payoutId: row.payoutId, amountCents };
    if (payout.status !== "due") {
      result.paid.push(entry);
      continue;
    }
    // A withholding on this payout that the accruals left no longer cover goes back to the owner
    // (S1c-2), so the payout never goes below zero and the refund or cancel is never refused.
    await releaseWithholdings(
      tx,
      audit,
      { id: row.payoutId, amountCents: Number(payout.amountCents), userId: row.userId, name: row.name },
      amountCents,
      new Date(),
    );
    await tx.delete(schema.payoutAccruals).where(eq(schema.payoutAccruals.id, row.id));
    await tx
      .update(schema.payouts)
      .set({ amountCents: sql`${schema.payouts.amountCents} - ${amountCents}`, updatedAt: new Date() })
      .where(eq(schema.payouts.id, row.payoutId));
    audit.record({
      section: "finance",
      action: "delete",
      entityType: "payout_accrual",
      entityId: row.id,
      summaryRu: `Снято начисление ${formatMoney(amountCents)} для ${row.name} за заказ ${label}: ${whyRu}`,
      diff: {
        before: {
          orderId: order.id,
          userId: row.userId,
          payoutId: row.payoutId,
          payModelId: row.payModelId,
          baseCents: Number(row.baseCents),
          rateBp: row.rateBp,
          amountCents,
          payoutCentsBefore: Number(payout.amountCents),
        },
        after: { payoutCentsAfter: Number(payout.amountCents) - amountCents, reason: whyRu },
      },
    });
    result.removed.push(entry);
  }
  return result;
}
