/**
 * Overpayments (S1c-1; docs/plans/s1-refunds.md § "Overpayments", the owner's rule 3 of
 * 22/12/2026): an installer's pay or a partner's commission already paid out for an order that
 * is no longer paid. The unpaid shares go by themselves (`unpayOrder`); what was paid out stays
 * where it is and becomes one `overpayments` row per share, for the owner to withhold or waive
 * (S1c-2).
 *
 * - `recordOverpayments`, from `unpayOrder`: what was paid for the share, all of it overpaid (an
 *   order that is not paid owes no share). An installer's share is the accrual of a paid payout;
 *   a partner's is the order's paid rows plus the owner's corrections kept with them (a paid
 *   R$ 45,00 and a kept −R$ 10,00 make R$ 35,00). Nothing paid, no row. A share already open is
 *   brought up to date, not written twice.
 * - `recomputeOverpayments`, from `onOrderPaid`: the order is paid again, so each open share
 *   owes its target again (what the order's money and amount give now: the installer's accrual
 *   at its own pay model and share, the partner's rate of the money received, at most the
 *   amount). The overpayment is paid less that target: lowered, or closed («заказ оплачен
 *   снова») once nothing of it is overpaid.
 *
 * Both run as the server, inside the caller's transaction, with the order row locked `FOR UPDATE`
 * and after the payouts and commissions (the lock order of the money path).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { shareOfShare } from "@/lib/margin-engine";
import { percentOf } from "@/lib/money";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { payModelTerms } from "@/server/margin/inputs";
import type { DroppedCommissions } from "@/server/partners/commissions";
import type { DroppedPay } from "@/server/payouts/accrual";
import { orderNumber } from "@/server/repositories/db/shared";
import { receivedOf } from "./received";

export interface OverpaymentLine {
  id: string;
  kind: "installer" | "partner";
  /** The installer, or the partner. */
  shareOf: string;
  name: string | null;
  paidCents: number;
  amountCents: number;
  status: "open" | "closed";
}

type Share = { kind: "installer" | "partner"; shareOf: string; name: string | null; paidCents: number };

const shareColumn = (kind: Share["kind"]) =>
  kind === "installer" ? schema.overpayments.userId : schema.overpayments.partnerId;

/** The share's live row (open or withheld), locked. */
async function liveShare(tx: DbExecutor, orderId: string, share: Pick<Share, "kind" | "shareOf">) {
  const [row] = await tx
    .select()
    .from(schema.overpayments)
    .where(
      and(
        eq(schema.overpayments.orderId, orderId),
        eq(schema.overpayments.kind, share.kind),
        eq(shareColumn(share.kind), share.shareOf),
        inArray(schema.overpayments.status, ["open", "withheld"]),
      ),
    )
    .for("update");
  return row ?? null;
}

const whoRu = (share: Pick<Share, "kind" | "name">) =>
  share.kind === "installer" ? (share.name ?? "монтажник") : `партнёр «${share.name ?? "?"}»`;

export async function recordOverpayments(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  shares: { pay: DroppedPay; commissions: DroppedCommissions },
  source: { paymentId: string; refundId: string | null },
  whyRu: string,
  now: Date,
): Promise<OverpaymentLine[]> {
  const label = orderNumber(order.number);
  const all: Share[] = shares.pay.paid.map((p) => ({
    kind: "installer" as const,
    shareOf: p.userId,
    name: p.name,
    paidCents: p.amountCents,
  }));
  const { commissions } = shares;
  const partnerPaid =
    commissions.paidCents + commissions.keptCorrections.reduce((sum, c) => sum + c.amountCents, 0);
  if (commissions.partnerId && partnerPaid > 0)
    all.push({
      kind: "partner",
      shareOf: commissions.partnerId,
      name: commissions.partnerName,
      paidCents: partnerPaid,
    });

  const lines: OverpaymentLine[] = [];
  for (const share of all) {
    if (share.paidCents <= 0) continue;
    const live = await liveShare(tx, order.id, share);
    // A withheld share is the owner's decision already (S1c-2): it stays as decided.
    if (live?.status === "withheld") continue;
    const values = {
      paymentId: source.paymentId,
      refundId: source.refundId,
      paidCents: share.paidCents,
      amountCents: share.paidCents,
      updatedAt: now,
    };
    let id: string;
    if (live) {
      await tx.update(schema.overpayments).set(values).where(eq(schema.overpayments.id, live.id));
      id = live.id;
    } else {
      const [row] = await tx
        .insert(schema.overpayments)
        .values({
          ...values,
          orderId: order.id,
          kind: share.kind,
          userId: share.kind === "installer" ? share.shareOf : null,
          partnerId: share.kind === "partner" ? share.shareOf : null,
          createdAt: now,
        })
        .returning({ id: schema.overpayments.id });
      id = row!.id;
    }
    audit.record({
      section: share.kind === "installer" ? "finance" : "partners",
      action: live ? "update" : "create",
      entityType: "overpayment",
      entityId: id,
      summaryRu: `Переплата ${whoRu(share)} по заказу ${label}: ${formatMoney(share.paidCents)} уже выплачено, а заказ больше не оплачен (${whyRu}). Ждёт решения владельца: удержать или простить`,
      diff: {
        before: live ? { paidCents: Number(live.paidCents), amountCents: Number(live.amountCents) } : null,
        after: {
          ...values,
          orderId: order.id,
          kind: share.kind,
          shareOf: share.shareOf,
          updatedAt: now.toISOString(),
        },
      },
    });
    lines.push({ id, ...share, amountCents: share.paidCents, status: "open" });
  }
  return lines;
}

/** What the share owes now that the order is paid again; null when it cannot be told. */
async function targetOf(
  tx: DbExecutor,
  order: { id: string; finalAmountCents: number | null },
  row: typeof schema.overpayments.$inferSelect,
): Promise<number | null> {
  const final = order.finalAmountCents ?? 0;
  if (row.kind === "installer") {
    const [accrual] = await tx
      .select({
        modelType: schema.payModels.type,
        modelParams: schema.payModels.params,
        orderShareBp: schema.orderInstallers.shareBp,
      })
      .from(schema.payoutAccruals)
      .innerJoin(schema.payModels, eq(schema.payModels.id, schema.payoutAccruals.payModelId))
      .leftJoin(
        schema.orderInstallers,
        and(
          eq(schema.orderInstallers.orderId, schema.payoutAccruals.orderId),
          eq(schema.orderInstallers.userId, schema.payoutAccruals.userId),
        ),
      )
      .where(and(eq(schema.payoutAccruals.orderId, order.id), eq(schema.payoutAccruals.userId, row.userId!)));
    if (!accrual || accrual.orderShareBp === null) return null;
    const terms = payModelTerms(accrual.modelType, accrual.modelParams);
    if (terms.type !== "pct_of_job") return null;
    return shareOfShare(final, terms.shareBp, accrual.orderShareBp);
  }
  const [accrual] = await tx
    .select({ rateBp: schema.partnerCommissions.rateBp })
    .from(schema.partnerCommissions)
    .where(
      and(
        eq(schema.partnerCommissions.orderId, order.id),
        eq(schema.partnerCommissions.partnerId, row.partnerId!),
        eq(schema.partnerCommissions.kind, "accrual"),
        eq(schema.partnerCommissions.status, "paid"),
      ),
    );
  if (!accrual) return null;
  const { receivedCents } = await receivedOf(tx, order.id);
  return percentOf(Math.min(receivedCents, final), accrual.rateBp);
}

export async function recomputeOverpayments(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number; finalAmountCents: number | null },
  now: Date,
): Promise<OverpaymentLine[]> {
  const open = await tx
    .select()
    .from(schema.overpayments)
    .where(and(eq(schema.overpayments.orderId, order.id), eq(schema.overpayments.status, "open")))
    .orderBy(
      schema.overpayments.kind,
      sql`coalesce(${schema.overpayments.userId}, ${schema.overpayments.partnerId})`,
    )
    .for("update");
  const label = orderNumber(order.number);
  const lines: OverpaymentLine[] = [];
  for (const row of open) {
    const target = await targetOf(tx, order, row);
    if (target === null) continue;
    const paid = Number(row.paidCents);
    const before = Number(row.amountCents);
    const amount = paid - target;
    const shareOf = (row.userId ?? row.partnerId)!;
    const [named] = await tx
      .execute<{ name: string }>(
        row.kind === "installer"
          ? sql`select name from users where id = ${shareOf}`
          : sql`select name from partners where id = ${shareOf}`,
      )
      .then((r) => r.rows);
    const share = { kind: row.kind, name: named?.name ?? null };
    if (amount <= 0) {
      const reason = "заказ оплачен снова: ничего не переплачено";
      await tx
        .update(schema.overpayments)
        .set({ status: "closed", reason, updatedAt: now })
        .where(eq(schema.overpayments.id, row.id));
      audit.record({
        section: row.kind === "installer" ? "finance" : "partners",
        action: "update",
        entityType: "overpayment",
        entityId: row.id,
        summaryRu: `Переплата ${whoRu(share)} по заказу ${label} закрыта: ${reason}`,
        diff: {
          before: { status: "open", amountCents: before },
          after: { status: "closed", targetCents: target },
        },
      });
      lines.push({
        id: row.id,
        kind: row.kind,
        shareOf,
        name: share.name,
        paidCents: paid,
        amountCents: before,
        status: "closed",
      });
      continue;
    }
    if (amount !== before) {
      await tx
        .update(schema.overpayments)
        .set({ amountCents: amount, updatedAt: now })
        .where(eq(schema.overpayments.id, row.id));
      audit.record({
        section: row.kind === "installer" ? "finance" : "partners",
        action: "update",
        entityType: "overpayment",
        entityId: row.id,
        summaryRu: `Переплата ${whoRu(share)} по заказу ${label}: ${formatMoney(before)} → ${formatMoney(amount)} (заказ оплачен снова, причитается ${formatMoney(target)} из выплаченных ${formatMoney(paid)})`,
        diff: { before: { amountCents: before }, after: { amountCents: amount, targetCents: target } },
      });
    }
    lines.push({
      id: row.id,
      kind: row.kind,
      shareOf,
      name: share.name,
      paidCents: paid,
      amountCents: amount,
      status: "open",
    });
  }
  return lines;
}
