/**
 * What follows an order turning paid (B-24, docs/BACKEND.md §4.4), whoever
 * turned it: the Pix webhook or reconcile job booking the last payment, or the
 * installer's Finish of an order paid in full by advances (B-21a).
 *
 * 1. The installers' payout accrual (`accrueOrderPayouts`), in the paying
 *    transaction: pay is money owed, so it is booked with the payment or not
 *    at all. Its inputs are checked by the database (pay model params, shares),
 *    so only a broken `payouts.rules` setting can stop it; the payment then
 *    rolls back too and is booked again by the bank's retry or the reconcile.
 * 2. The margin snapshot (`snapshotOnClose`, B-19b), in a savepoint that never
 *    throws: a margin that cannot be computed is taken by the nightly job.
 *
 * 3. The review request (`queueOnPaid`, B-26), in a savepoint that never
 *    throws: planned for +2 h (setting `reviews.request`); one that cannot be
 *    planned is taken by the job `review_request_dispatch`.
 *
 * 4. The partner's commission (`accruePartnerCommission`, B-42), in the
 *    paying transaction like the installers' pay: a commission is money owed.
 *    It cannot fail on its own data (rate and base are checked by the
 *    database), so it never stops a payment.
 */
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { snapshotOnClose } from "@/server/margin/snapshot";
import { lockOrderPayouts } from "@/server/payouts/withholdings";
import { recomputeOverpayments, type OverpaymentLine } from "./overpayments";
import { accruePartnerCommission, type AccrualOutcome } from "@/server/partners/commissions";
import { accrueOrderPayouts, type AccrualResult } from "@/server/payouts/accrual";
import { queueOnPaid } from "@/server/reviews/service";
import { orderNumber } from "@/server/repositories/db/shared";

export interface OrderPaidResult {
  accrual: AccrualResult;
  margin: Awaited<ReturnType<typeof snapshotOnClose>>;
  review: Awaited<ReturnType<typeof queueOnPaid>>;
  commission: AccrualOutcome;
  /** Overpayments of the order recomputed now that it is paid again (S1c). */
  overpayments: OverpaymentLine[];
}

const REASON_RU = {
  no_pay_model: "нет модели оплаты на дату оплаты",
  monthly_pay: "оклад или бонус за месяц, считается в зарплате",
} as const;

/**
 * Call inside the transaction that made the order paid, with the order row
 * locked and the `system` row scope. Does nothing for an order that is not
 * paid. Idempotent: a second call accrues nothing new.
 */
export async function onOrderPaid(
  tx: DbExecutor,
  audit: AuditRecorder,
  orderId: string,
  now: Date,
): Promise<OrderPaidResult | null> {
  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      finalAmountCents: schema.orders.finalAmountCents,
      paidAt: schema.orders.paidAt,
    })
    .from(schema.orders)
    .where(eq(schema.orders.id, orderId));
  if (!order || order.status !== "paid") return null;

  // The installers' due payouts first, before the accrual or the overpayments lock any of them.
  await lockOrderPayouts(tx, order.id);
  const accrual = await accrueOrderPayouts(tx, audit, order);
  // Pay that was not accrued is said once, in the order's journal, so the owner sees why.
  const notAccrued = accrual.skipped.filter((s) => s.reason !== "already_accrued");
  if (accrual.noInstallers || notAccrued.length > 0)
    audit.record({
      section: "finance",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: accrual.noInstallers
        ? `Заказ ${orderNumber(order.number)} оплачен, начислять некому: в заказе нет монтажников`
        : `Заказ ${orderNumber(order.number)} оплачен, без начисления по заказу: ${notAccrued
            .map((s) => `${s.name} (${REASON_RU[s.reason as keyof typeof REASON_RU]})`)
            .join(", ")}`,
      diff: {
        after: {
          noInstallers: accrual.noInstallers,
          notAccrued: notAccrued.map((s) => ({ userId: s.userId, reason: s.reason })),
        },
      },
    });
  const commission = await accruePartnerCommission(tx, audit, order);
  const margin = await snapshotOnClose(tx, audit, order.id, now);
  const review = await queueOnPaid(tx, audit, order.id, now);
  // Shares paid out while the order was not paid owe their target again (S1c).
  const overpayments = await recomputeOverpayments(tx, audit, order, now);
  return { accrual, margin, review, commission, overpayments };
}
