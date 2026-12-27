/**
 * What follows an order that stops being paid (S1, docs/plans/s1-refunds.md):
 * a payment cancelled as a mistake (S1a) or money given back that the order
 * waits for again (S1b). One rule for shares: an order that is not paid keeps
 * no unpaid shares. Unpaid installer pay leaves its payout (`dropOrderPay`),
 * unpaid partner commission is cancelled with the payment that paid the order
 * (`dropOrderCommissions`), the margin snapshot goes. What was already paid
 * out stays, is returned, is said once on the order and becomes an
 * overpayment the owner decides on (S1c, `recordOverpayments`). Call with the order row locked `FOR UPDATE` and the
 * `system` row scope.
 */
import { and, eq, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { dropOrderCommissions, type DroppedCommissions } from "@/server/partners/commissions";
import { dropOrderPay, type DroppedPay } from "@/server/payouts/accrual";
import { orderNumber } from "@/server/repositories/db/shared";
import { lockOrderPayouts } from "@/server/payouts/withholdings";
import { recordOverpayments, type OverpaymentLine } from "./overpayments";

export interface UnpaidOrder {
  pay: DroppedPay;
  commissions: DroppedCommissions;
  marginRemoved: boolean;
  /** Shares already paid out, now overpayments the owner decides on (S1c). */
  overpayments: OverpaymentLine[];
}

export async function unpayOrder(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  /** The payment the order was paid by and no longer is: cancelled, or refunded. */
  paymentId: string,
  whyRu: string,
  now: Date,
  /** The refund that did it, when it was a refund. */
  refundId: string | null = null,
): Promise<UnpaidOrder> {
  const label = orderNumber(order.number);
  // The installers' due payouts first, before the accrual or the overpayments lock any of them.
  await lockOrderPayouts(tx, order.id);
  const pay = await dropOrderPay(tx, audit, order, whyRu);
  const commissions = await dropOrderCommissions(tx, audit, order, paymentId, whyRu, now);
  const marginRemoved = await dropOrderMargin(tx, audit, order, whyRu);
  const overpayments = await recordOverpayments(
    tx,
    audit,
    order,
    { pay, commissions },
    { paymentId, refundId },
    whyRu,
    now,
  );
  // Said from the overpayments written, so the line and the rows agree (a kept correction counts).
  const over = overpayments.map((o) =>
    o.kind === "installer"
      ? `${o.name ?? "монтажник"} ${formatMoney(o.amountCents)}`
      : `партнёр «${o.name ?? "?"}» ${formatMoney(o.amountCents)}`,
  );
  if (over.length > 0)
    audit.record({
      section: "finance",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: `Заказ ${label} больше не оплачен, но уже выплачено по нему: ${over.join(", ")}. Переплата записана и ждёт решения владельца`,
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
  return { pay, commissions, marginRemoved, overpayments };
}

/** An order that is no longer paid has no margin: its snapshot row goes, journalled with its figures. */
export async function dropOrderMargin(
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

/**
 * Whether the owner's «оплачено вручную» mark was ever cleared on the order
 * (B-42e: the money came in full later). Such an order's payments and refunds
 * wait for the step that puts the mark back (S1b-2b), like an order that still
 * carries the mark.
 */
export async function hadOverride(tx: DbExecutor, orderId: string): Promise<boolean> {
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
