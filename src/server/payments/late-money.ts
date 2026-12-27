/**
 * Money after a hand-marked paid order (B-42e, docs/BACKEND.md §4.4): an
 * order the owner marked paid by hand (`moveOrder` override, B-14) with less
 * received than its final amount still takes the rest, by «Оплата получена»
 * (`recordManualPayment`) or a Pix matched from the inbox
 * (`matchUnmatchedPix`). Those services write the payment and its income row
 * as for any order; this module does what is different for such an order:
 *
 * - the order stays `paid` with its `paid_at` (the day of the mark), and
 *   `onOrderPaid` is not run again, so installer pay and the margin snapshot
 *   (both on the final amount since the mark) do not change;
 * - the partner's commission is topped up for this payment
 *   (`topUpPartnerCommission`);
 * - once the confirmed payments reach the final amount, the override is
 *   cleared with a journal entry that keeps who set it, when and why, so a
 *   paid order with money missing is always one that still has its override.
 *
 * Call inside the paying transaction, with the order row locked and the
 * `system` row scope, after the payment row is written.
 */
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { topUpPartnerCommission, type TopUpOutcome } from "@/server/partners/commissions";
import { orderNumber } from "@/server/repositories/db/shared";
import { recomputeOverpayments } from "./overpayments";

export interface LateMoneyOrder {
  id: string;
  number: number;
  status: string;
  finalAmountCents: number | null;
  paidAt: Date | null;
  paidOverrideBy: string | null;
  paidOverrideReason: string | null;
}

/** An order marked paid by hand whose confirmed payments are below its final amount. */
export const takesLateMoney = (order: LateMoneyOrder, confirmedCents: number): boolean =>
  order.status === "paid" &&
  order.paidOverrideBy !== null &&
  order.finalAmountCents !== null &&
  confirmedCents < order.finalAmountCents;

export interface LateMoneyResult {
  topUp: TopUpOutcome;
  /** The override was cleared: the order is now paid in full. */
  overrideCleared: boolean;
}

export async function afterLateMoney(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: LateMoneyOrder & { finalAmountCents: number },
  payment: { id: string; amountCents: number },
  confirmedCents: number,
  now: Date,
): Promise<LateMoneyResult> {
  const topUp = await topUpPartnerCommission(tx, audit, order, payment, confirmedCents);
  // Money after a hand mark: shares paid out while the order was not paid owe their target again
  // (S1c), as `onOrderPaid` does when an order turns paid.
  await recomputeOverpayments(tx, audit, order, now);
  if (confirmedCents < order.finalAmountCents) return { topUp, overrideCleared: false };

  const [marker] = await tx
    .select({ name: schema.users.name })
    .from(schema.users)
    .where(eq(schema.users.id, order.paidOverrideBy!));
  await tx
    .update(schema.orders)
    .set({ paidOverrideBy: null, paidOverrideReason: null, updatedAt: now })
    .where(eq(schema.orders.id, order.id));
  const markedOn = order.paidAt
    ? order.paidAt.toLocaleDateString("ru-RU", { timeZone: "America/Sao_Paulo" })
    : "—";
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu: `Заказ ${orderNumber(order.number)} оплачен полностью: ${formatMoney(confirmedCents)} из ${formatMoney(order.finalAmountCents)}; отметка «оплачено вручную» (${marker?.name ?? "владелец"}, ${markedOn}, причина: ${order.paidOverrideReason}) снята`,
    diff: {
      before: {
        paidOverrideBy: order.paidOverrideBy,
        paidOverrideReason: order.paidOverrideReason,
        paidAt: order.paidAt?.toISOString() ?? null,
      },
      after: {
        paidOverrideBy: null,
        paidOverrideReason: null,
        confirmedCents,
        finalAmountCents: order.finalAmountCents,
      },
    },
  });
  return { topUp, overrideCleared: true };
}
