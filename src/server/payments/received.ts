/**
 * An order's received money (S1, docs/plans/s1-refunds.md): its confirmed
 * payments less their live refunds (a refund the owner cancelled counts for
 * nothing). Invariant 2 counts this figure: the order's
 * state, what is still due, the Pix charge, the partner's commission base and
 * the money check of the database (migration 0032) all read it, so a refund
 * changes them all at once.
 *
 * A payment cancelled as a mistake (`reversed`) counts for nothing; only a
 * confirmed payment can have refunds (the database refuses any other), so the
 * refunds below are always those of counted payments.
 */
import { and, eq, inArray, isNotNull, isNull, max, sql, type SQL } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { DbExecutor } from "@/server/audit/types";

export interface ReceivedMoney {
  /** Sum of the order's confirmed payments. */
  confirmedCents: number;
  /** Sum of their live refunds. */
  refundedCents: number;
  /** Confirmed less refunded: what the order holds. */
  receivedCents: number;
  /** The newest confirmed payment's time: an order turning paid takes it as `paid_at`. */
  lastPaidAt: Date | null;
}

/** The order's received money. Reads what the caller's row scope lets it see. */
export async function receivedOf(tx: DbExecutor, orderId: string): Promise<ReceivedMoney> {
  const [paid] = await tx
    .select({
      confirmed: sql<string>`coalesce(sum(${schema.payments.amountCents}), 0)::text`,
      lastAt: max(schema.payments.paidAt),
    })
    .from(schema.payments)
    .where(and(eq(schema.payments.orderId, orderId), eq(schema.payments.status, "confirmed")));
  const [back] = await tx
    .select({ refunded: sql<string>`coalesce(sum(${schema.paymentRefunds.amountCents}), 0)::text` })
    .from(schema.paymentRefunds)
    .innerJoin(schema.payments, eq(schema.payments.id, schema.paymentRefunds.paymentId))
    .where(
      and(
        eq(schema.paymentRefunds.orderId, orderId),
        eq(schema.payments.status, "confirmed"),
        isNull(schema.paymentRefunds.reversedAt),
      ),
    );
  const confirmedCents = Number(paid?.confirmed ?? 0);
  const refundedCents = Number(back?.refunded ?? 0);
  return {
    confirmedCents,
    refundedCents,
    receivedCents: confirmedCents - refundedCents,
    lastPaidAt: paid?.lastAt ?? null,
  };
}

/**
 * Received money per order, for the orders named (or every order with a
 * confirmed payment when `orderIds` is null). Orders with nothing confirmed
 * are left out of the map.
 */
export async function receivedByOrder(
  tx: DbExecutor,
  orderIds: readonly string[] | null,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (orderIds !== null && orderIds.length === 0) return result;
  const ids = orderIds === null ? undefined : [...new Set(orderIds)];
  const paid = await tx
    .select({
      orderId: schema.payments.orderId,
      cents: sql<string>`coalesce(sum(${schema.payments.amountCents}), 0)::text`,
    })
    .from(schema.payments)
    .where(
      and(
        eq(schema.payments.status, "confirmed"),
        ids ? inArray(schema.payments.orderId, ids) : isNotNull(schema.payments.orderId),
      ),
    )
    .groupBy(schema.payments.orderId);
  for (const row of paid) if (row.orderId) result.set(row.orderId, Number(row.cents));
  if (result.size === 0) return result;
  const back = await tx
    .select({
      orderId: schema.paymentRefunds.orderId,
      cents: sql<string>`coalesce(sum(${schema.paymentRefunds.amountCents}), 0)::text`,
    })
    .from(schema.paymentRefunds)
    .innerJoin(schema.payments, eq(schema.payments.id, schema.paymentRefunds.paymentId))
    .where(
      and(
        eq(schema.payments.status, "confirmed"),
        isNull(schema.paymentRefunds.reversedAt),
        inArray(schema.paymentRefunds.orderId, [...result.keys()]),
      ),
    )
    .groupBy(schema.paymentRefunds.orderId);
  for (const row of back)
    if (row.orderId) result.set(row.orderId, (result.get(row.orderId) ?? 0) - Number(row.cents));
  return result;
}

/**
 * The same figure as a SQL expression, for raw queries: `orderId` is the SQL
 * of the order's id (a column or a parameter).
 */
export const receivedSql = (orderId: SQL): SQL =>
  sql`(coalesce((select sum(p.amount_cents) from payments p
                  where p.order_id = ${orderId} and p.status = 'confirmed'), 0)
     - coalesce((select sum(r.amount_cents) from payment_refunds r
                  join payments p on p.id = r.payment_id
                  where r.order_id = ${orderId} and p.status = 'confirmed'
                    and r.reversed_at is null), 0))`;
