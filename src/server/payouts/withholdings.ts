/**
 * Withholdings on an installer's payout (S1c-2; docs/plans/s1-refunds.md § "Overpayments"):
 * the lines of `payout_adjustments` that take an overpayment off a payout (below 0) or give part
 * of it back (above 0). A payout's amount is its accruals plus these lines.
 *
 * - `payoutForLine`: the person's earliest payout that is still due and holds at least `need`
 *   (0 for a give-back), locked; null when there is none.
 * - `addPayoutLine`: one line on a due payout, the payout moved by it, journalled.
 * - `releaseWithholdings`: before an accrual leaves a due payout (an order no longer paid, or a
 *   lower amount), the withholdings that the accruals left would no longer cover are given back
 *   on that payout, and that part of each overpayment goes back to open for the owner, so the
 *   payout never goes below zero and the refund or cancel that caused it is never refused.
 *
 * This module imports nothing from the accrual or overpayment modules, so both can use it.
 * Call with the payout row locked `FOR UPDATE` and the `system` row scope.
 */
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";

export async function payoutForLine(tx: DbExecutor, userId: string, need: number) {
  const [row] = await tx
    .select({ id: schema.payouts.id, amountCents: schema.payouts.amountCents })
    .from(schema.payouts)
    .where(
      and(
        eq(schema.payouts.userId, userId),
        eq(schema.payouts.status, "due"),
        gte(schema.payouts.amountCents, need),
      ),
    )
    .orderBy(schema.payouts.periodStart)
    .limit(1)
    .for("update");
  return row ? { id: row.id, amountCents: Number(row.amountCents) } : null;
}

/**
 * Every payout of these people that is still due, locked in one order (person by user id, then
 * period): taken before any overpayment row, so a payout losing pay and a decision or a paying
 * step on another order wait for each other instead of deadlocking.
 */
export async function lockDuePayouts(tx: DbExecutor, userIds: readonly string[]): Promise<void> {
  if (userIds.length === 0) return;
  await tx
    .select({ id: schema.payouts.id })
    .from(schema.payouts)
    .where(and(inArray(schema.payouts.userId, [...userIds]), eq(schema.payouts.status, "due")))
    .orderBy(schema.payouts.userId, schema.payouts.periodStart)
    .for("update");
}

/**
 * The due payouts of every installer of the order (its team, its accruals, its overpayments),
 * locked as `lockDuePayouts` does: taken first by the paying and unpaying paths, before the
 * accrual or the overpayments touch any of them, so two orders with the same installers queue.
 */
export async function lockOrderPayouts(tx: DbExecutor, orderId: string): Promise<void> {
  const rows = await tx.execute<{ user_id: string }>(
    sql`select user_id from order_installers where order_id = ${orderId}
        union select user_id from payout_accruals where order_id = ${orderId}
        union select user_id from overpayments where order_id = ${orderId} and user_id is not null`,
  );
  await lockDuePayouts(
    tx,
    rows.rows.map((r) => r.user_id),
  );
}

/** The due payouts that still carry part of this overpayment's withholding, earliest first. */
export async function withheldOn(tx: DbExecutor, overpaymentId: string) {
  const rows = await tx
    .select({
      id: schema.payouts.id,
      amountCents: schema.payouts.amountCents,
      net: sql<string>`sum(${schema.payoutAdjustments.amountCents})`,
    })
    .from(schema.payoutAdjustments)
    .innerJoin(schema.payouts, eq(schema.payouts.id, schema.payoutAdjustments.payoutId))
    .where(and(eq(schema.payoutAdjustments.overpaymentId, overpaymentId), eq(schema.payouts.status, "due")))
    .groupBy(schema.payouts.id, schema.payouts.amountCents, schema.payouts.periodStart)
    .having(lt(sql`sum(${schema.payoutAdjustments.amountCents})`, 0))
    .orderBy(schema.payouts.periodStart);
  return rows.map((r) => ({ id: r.id, amountCents: Number(r.amountCents), withheldCents: -Number(r.net) }));
}

export async function addPayoutLine(
  tx: DbExecutor,
  audit: AuditRecorder,
  line: {
    payoutId: string;
    payoutCents: number;
    person: { id: string; name: string };
    overpaymentId: string;
    amountCents: number;
    reason: string;
    actorId: string | null;
  },
  now: Date,
): Promise<string> {
  const [row] = await tx
    .insert(schema.payoutAdjustments)
    .values({
      payoutId: line.payoutId,
      userId: line.person.id,
      overpaymentId: line.overpaymentId,
      amountCents: line.amountCents,
      reason: line.reason,
      createdBy: line.actorId,
    })
    .returning({ id: schema.payoutAdjustments.id });
  await tx
    .update(schema.payouts)
    .set({ amountCents: sql`${schema.payouts.amountCents} + ${line.amountCents}`, updatedAt: now })
    .where(eq(schema.payouts.id, line.payoutId));
  audit.record({
    section: "finance",
    action: "create",
    entityType: "payout_adjustment",
    entityId: row!.id,
    summaryRu: `Выплата ${line.person.name}: ${line.amountCents < 0 ? "удержано" : "возвращено"} ${formatMoney(Math.abs(line.amountCents))} (${line.reason})`,
    diff: {
      after: {
        payoutId: line.payoutId,
        overpaymentId: line.overpaymentId,
        amountCents: line.amountCents,
        payoutCents: line.payoutCents + line.amountCents,
      },
    },
  });
  return row!.id;
}

/**
 * The payout (locked, due) is about to go down by `dropCents`. When what is left would be below
 * zero, the withholdings on it are given back newest first for the uncovered part, and each part
 * goes back to the overpayment's open row. Returns the payout's amount after the give-backs.
 */
export async function releaseWithholdings(
  tx: DbExecutor,
  audit: AuditRecorder,
  payout: { id: string; amountCents: number; userId: string; name: string },
  dropCents: number,
  now: Date,
  /** Why the payout loses pay, said on the line that gives the withholding back. */
  reason = "удержание снято: заказ с этой выплаты больше не оплачен",
): Promise<number> {
  let amount = payout.amountCents;
  let short = dropCents - amount;
  if (short <= 0) return amount;
  const lines = await tx
    .select({
      overpaymentId: schema.payoutAdjustments.overpaymentId,
      cents: sql<string>`sum(${schema.payoutAdjustments.amountCents})`,
      last: sql<Date>`max(${schema.payoutAdjustments.createdAt})`,
    })
    .from(schema.payoutAdjustments)
    .where(eq(schema.payoutAdjustments.payoutId, payout.id))
    .groupBy(schema.payoutAdjustments.overpaymentId)
    .having(lt(sql`sum(${schema.payoutAdjustments.amountCents})`, 0))
    .orderBy(desc(sql`max(${schema.payoutAdjustments.createdAt})`));
  for (const line of lines) {
    if (short <= 0) break;
    const [row] = await tx
      .select()
      .from(schema.overpayments)
      .where(eq(schema.overpayments.id, line.overpaymentId))
      .for("update");
    if (!row || row.status !== "withheld") continue;
    const part = Math.min(short, -Number(line.cents), Number(row.amountCents));
    if (part <= 0) continue;
    await addPayoutLine(
      tx,
      audit,
      {
        payoutId: payout.id,
        payoutCents: amount,
        person: { id: payout.userId, name: payout.name },
        overpaymentId: row.id,
        amountCents: part,
        reason,
        actorId: null,
      },
      now,
    );
    amount += part;
    short -= part;
    await lowerDecided(tx, audit, row, part, reason, now);
    await raiseOpen(tx, audit, row, part, now);
  }
  return amount;
}

/**
 * A payout just undone (due again, S1c-3): for each overpayment it withholds, more than what still
 * stays withheld may sit on it, when the overpayment was given back meanwhile on another payout
 * (this one was paid out then). The excess moves: a plus line here, a minus line on the due payout
 * that holds the give-back. When the give-back was paid out the undo is refused
 * (`given_back_paid`: undo that later payout first), and when that payout holds too little now
 * (`given_back_short`), so a later refund never meets a payout below 0.
 */
export async function rebalanceUndonePayout(
  tx: DbExecutor,
  audit: AuditRecorder,
  payout: { id: string; userId: string; name: string },
  now: Date,
): Promise<"ok" | "given_back_paid" | "given_back_short"> {
  await lockDuePayouts(tx, [payout.userId]);
  const [person] = await tx
    .select({ name: schema.users.name })
    .from(schema.users)
    .where(eq(schema.users.id, payout.userId));
  const name = person?.name ?? (payout.name || "монтажник");
  const held = await tx
    .select({
      overpaymentId: schema.payoutAdjustments.overpaymentId,
      net: sql<string>`sum(${schema.payoutAdjustments.amountCents})`,
    })
    .from(schema.payoutAdjustments)
    .where(eq(schema.payoutAdjustments.payoutId, payout.id))
    .groupBy(schema.payoutAdjustments.overpaymentId)
    .having(lt(sql`sum(${schema.payoutAdjustments.amountCents})`, 0))
    .orderBy(schema.payoutAdjustments.overpaymentId);
  for (const line of held) {
    const [row] = await tx
      .select()
      .from(schema.overpayments)
      .where(eq(schema.overpayments.id, line.overpaymentId))
      .for("update");
    if (!row) continue;
    const withheld = row.status === "withheld" ? Number(row.amountCents) : 0;
    // What its lines hold on each due payout: this one may keep only what stays withheld and is
    // not withheld on another due payout already.
    const nets = await tx
      .select({
        id: schema.payouts.id,
        amountCents: schema.payouts.amountCents,
        net: sql<string>`sum(${schema.payoutAdjustments.amountCents})`,
      })
      .from(schema.payoutAdjustments)
      .innerJoin(schema.payouts, eq(schema.payouts.id, schema.payoutAdjustments.payoutId))
      .where(and(eq(schema.payoutAdjustments.overpaymentId, row.id), eq(schema.payouts.status, "due")))
      .groupBy(schema.payouts.id, schema.payouts.amountCents, schema.payouts.periodStart)
      .orderBy(schema.payouts.periodStart);
    const elsewhere = nets
      .filter((n) => n.id !== payout.id && Number(n.net) < 0)
      .reduce((t, n) => t - Number(n.net), 0);
    let excess = -Number(line.net) - Math.max(0, withheld - elsewhere);
    if (excess <= 0) continue;
    const reason = "выплата отменена: удержание перенесено туда, где стоит его возврат";
    for (const other of nets) {
      if (excess <= 0) break;
      if (other.id === payout.id || Number(other.net) <= 0) continue;
      const part = Math.min(excess, Number(other.net));
      if (Number(other.amountCents) < part) return "given_back_short";
      const [here] = await tx
        .select({ amountCents: schema.payouts.amountCents })
        .from(schema.payouts)
        .where(eq(schema.payouts.id, payout.id));
      const person = { id: payout.userId, name };
      const common = { person, overpaymentId: row.id, reason, actorId: null };
      await addPayoutLine(
        tx,
        audit,
        { ...common, payoutId: payout.id, payoutCents: Number(here!.amountCents), amountCents: part },
        now,
      );
      await addPayoutLine(
        tx,
        audit,
        { ...common, payoutId: other.id, payoutCents: Number(other.amountCents), amountCents: -part },
        now,
      );
      excess -= part;
    }
    if (excess > 0) return "given_back_paid";
  }
  return "ok";
}

/** A decided row (withheld or waived) goes down by `cents`, closed at zero. */
export async function lowerDecided(
  tx: DbExecutor,
  audit: AuditRecorder,
  row: typeof schema.overpayments.$inferSelect,
  cents: number,
  reason: string,
  now: Date,
): Promise<void> {
  const before = Number(row.amountCents);
  const after = before - cents;
  if (after <= 0)
    await tx
      .update(schema.overpayments)
      .set({ status: "closed", reason, updatedAt: now })
      .where(eq(schema.overpayments.id, row.id));
  else
    await tx
      .update(schema.overpayments)
      .set({ amountCents: after, updatedAt: now })
      .where(eq(schema.overpayments.id, row.id));
  audit.record({
    section: row.kind === "installer" ? "finance" : "partners",
    action: "update",
    entityType: "overpayment",
    entityId: row.id,
    summaryRu: `Переплата ${row.status === "withheld" ? "удержанная" : "прощённая"} ${formatMoney(before)} → ${formatMoney(Math.max(after, 0))}: ${reason}`,
    diff: {
      before: { status: row.status, amountCents: before },
      after: after <= 0 ? { status: "closed", reason } : { amountCents: after },
    },
  });
}

/** The share's open row goes up by `cents` (created from the decided row when there is none). */
export async function raiseOpen(
  tx: DbExecutor,
  audit: AuditRecorder,
  from: typeof schema.overpayments.$inferSelect,
  cents: number,
  now: Date,
): Promise<void> {
  const shareOf = from.kind === "installer" ? schema.overpayments.userId : schema.overpayments.partnerId;
  const [open] = await tx
    .select()
    .from(schema.overpayments)
    .where(
      and(
        eq(schema.overpayments.orderId, from.orderId),
        eq(schema.overpayments.kind, from.kind),
        eq(shareOf, (from.userId ?? from.partnerId)!),
        eq(schema.overpayments.status, "open"),
      ),
    )
    .for("update");
  let id: string;
  let after: number;
  if (open) {
    after = Number(open.amountCents) + cents;
    await tx
      .update(schema.overpayments)
      .set({ amountCents: after, paidCents: Math.max(Number(open.paidCents), after), updatedAt: now })
      .where(eq(schema.overpayments.id, open.id));
    id = open.id;
  } else {
    after = cents;
    const [row] = await tx
      .insert(schema.overpayments)
      .values({
        orderId: from.orderId,
        kind: from.kind,
        userId: from.userId,
        partnerId: from.partnerId,
        paymentId: from.paymentId,
        refundId: from.refundId,
        paidCents: Math.max(Number(from.paidCents), cents),
        amountCents: cents,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.overpayments.id });
    id = row!.id;
  }
  audit.record({
    section: from.kind === "installer" ? "finance" : "partners",
    action: open ? "update" : "create",
    entityType: "overpayment",
    entityId: id,
    summaryRu: `Переплата снова ждёт решения владельца: ${formatMoney(after)} (из ранее решённой ${formatMoney(cents)})`,
    diff: { after: { status: "open", amountCents: after, fromOverpaymentId: from.id } },
  });
}
