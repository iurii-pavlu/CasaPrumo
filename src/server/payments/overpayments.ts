/**
 * Overpayments (S1c-1; docs/plans/s1-refunds.md § "Overpayments", the owner's rule 3 of
 * 22/12/2026): an installer's pay or a partner's commission already paid out for an order that
 * no longer owes it. The unpaid shares go by themselves (`unpayOrder`); what was paid out stays
 * where it is and becomes one `overpayments` row per share, for the owner to withhold or waive
 * (S1c-2).
 *
 * Every figure is read again from the rows, never carried over (the owner may correct a
 * commission while the row is open):
 *
 * - **Paid** for the share: an installer's accruals for the order in payouts already paid; a
 *   partner's live rows for the order (accrual, top-ups, the automatic refund corrections and the
 *   owner's own corrections, paid or kept).
 * - **Owed** for the share: nothing while the order is not paid; once it is paid, the installer's
 *   accrual at its own pay model and share of the order, and the partner's rate of the money
 *   received (at most the amount) plus the owner's own live corrections, which stay his.
 *
 * - `recordOverpayments`, from `unpayOrder`: one open row per share with something paid, holding
 *   all of it (nothing is owed). A share already open is brought up to date.
 * - `recomputeOverpayments`, from `onOrderPaid` and when money comes after a hand mark
 *   (`afterLateMoney`): each open share is paid less owed now, lowered, or `closed` once nothing
 *   is overpaid. When the installer is owed more than was paid, the order's journal says so.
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

type Kind = "installer" | "partner";
type Share = { kind: Kind; shareOf: string; name: string | null };

const shareColumn = (kind: Kind) =>
  kind === "installer" ? schema.overpayments.userId : schema.overpayments.partnerId;

const whoRu = (share: Pick<Share, "kind" | "name">) =>
  share.kind === "installer" ? (share.name ?? "монтажник") : `партнёр «${share.name ?? "?"}»`;

const sectionOf = (kind: Kind) => (kind === "installer" ? "finance" : "partners");

/** What was paid out for the share, read from the rows. */
async function paidOf(tx: DbExecutor, orderId: string, share: Pick<Share, "kind" | "shareOf">) {
  const [row] = await tx
    .execute<{ cents: string }>(
      share.kind === "installer"
        ? sql`select coalesce(sum(a.amount_cents), 0) as cents from payout_accruals a
                join payouts p on p.id = a.payout_id
               where a.order_id = ${orderId} and a.user_id = ${share.shareOf} and p.status = 'paid'`
        : sql`select coalesce(sum(amount_cents), 0) as cents from partner_commissions
               where order_id = ${orderId} and partner_id = ${share.shareOf} and status <> 'cancelled'`,
    )
    .then((r) => r.rows);
  return Number(row?.cents ?? 0);
}

/** What the share is owed now; null when it cannot be told (no pay model or team row). */
async function owedOf(
  tx: DbExecutor,
  order: { id: string; status: string; finalAmountCents: number | null },
  share: Pick<Share, "kind" | "shareOf">,
): Promise<number | null> {
  if (order.status !== "paid") return 0;
  const final = order.finalAmountCents ?? 0;
  if (share.kind === "installer") {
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
      .where(
        and(eq(schema.payoutAccruals.orderId, order.id), eq(schema.payoutAccruals.userId, share.shareOf)),
      );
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
        eq(schema.partnerCommissions.partnerId, share.shareOf),
        eq(schema.partnerCommissions.kind, "accrual"),
        sql`${schema.partnerCommissions.status} <> 'cancelled'`,
      ),
    );
  if (!accrual) return null;
  const { receivedCents } = await receivedOf(tx, order.id);
  const [own] = await tx
    .execute<{ cents: string }>(
      sql`select coalesce(sum(amount_cents), 0) as cents from partner_commissions
           where order_id = ${order.id} and partner_id = ${share.shareOf} and kind = 'correction'
             and refund_id is null and status <> 'cancelled'`,
    )
    .then((r) => r.rows);
  // Never below 0: a deduction larger than the rate of the money received leaves nothing owed,
  // not a debt beyond what was paid (the row's amount stays at most what was paid).
  return Math.max(0, percentOf(Math.min(receivedCents, final), accrual.rateBp) + Number(own?.cents ?? 0));
}

async function nameOf(tx: DbExecutor, share: Pick<Share, "kind" | "shareOf">) {
  const [named] = await tx
    .execute<{ name: string }>(
      share.kind === "installer"
        ? sql`select name from users where id = ${share.shareOf}`
        : sql`select name from partners where id = ${share.shareOf}`,
    )
    .then((r) => r.rows);
  return named?.name ?? null;
}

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
  const all: Share[] = [...new Map(shares.pay.paid.map((p) => [p.userId, p.name])).entries()].map(
    ([shareOf, name]) => ({ kind: "installer" as const, shareOf, name }),
  );
  if (shares.commissions.partnerId)
    all.push({
      kind: "partner",
      shareOf: shares.commissions.partnerId,
      name: shares.commissions.partnerName,
    });

  const lines: OverpaymentLine[] = [];
  for (const share of all) {
    // The order is not paid: nothing is owed, so all that was paid is overpaid.
    const paid = await paidOf(tx, order.id, share);
    if (paid <= 0) continue;
    const [live] = await tx
      .select()
      .from(schema.overpayments)
      .where(
        and(
          eq(schema.overpayments.orderId, order.id),
          eq(schema.overpayments.kind, share.kind),
          eq(shareColumn(share.kind), share.shareOf),
          inArray(schema.overpayments.status, ["open", "withheld"]),
        ),
      )
      .for("update");
    // A withheld share is the owner's decision already (S1c-2): it stays as decided.
    if (live?.status === "withheld") continue;
    const values = {
      paymentId: source.paymentId,
      refundId: source.refundId,
      paidCents: paid,
      amountCents: paid,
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
      section: sectionOf(share.kind),
      action: live ? "update" : "create",
      entityType: "overpayment",
      entityId: id,
      summaryRu: `Переплата ${whoRu(share)} по заказу ${label}: ${formatMoney(paid)} уже выплачено, а заказ больше не оплачен (${whyRu}). Ждёт решения владельца: удержать или простить`,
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
    lines.push({ id, ...share, paidCents: paid, amountCents: paid, status: "open" });
  }
  return lines;
}

export async function recomputeOverpayments(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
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
  if (open.length === 0) return [];
  const [state] = await tx
    .select({ status: schema.orders.status, finalAmountCents: schema.orders.finalAmountCents })
    .from(schema.orders)
    .where(eq(schema.orders.id, order.id));
  const label = orderNumber(order.number);
  const lines: OverpaymentLine[] = [];
  for (const row of open) {
    const share: Share = {
      kind: row.kind,
      shareOf: (row.userId ?? row.partnerId)!,
      name: null,
    };
    share.name = await nameOf(tx, share);
    const owed = await owedOf(tx, { id: order.id, ...state! }, share);
    if (owed === null) {
      // Nothing tells what the share is owed now: the row stays as it is, and the order says why.
      audit.record({
        section: sectionOf(share.kind),
        action: "update",
        entityType: "order",
        entityId: order.id,
        summaryRu: `Заказ ${label}: переплату ${whoRu(share)} не пересчитать (нет модели оплаты или доли в заказе), она ждёт решения владельца`,
        diff: { after: { overpaymentId: row.id } },
      });
      continue;
    }
    const paid = await paidOf(tx, order.id, share);
    const before = Number(row.amountCents);
    const amount = paid - owed;
    if (amount <= 0) {
      const reason = "заказ оплачен снова: ничего не переплачено";
      await tx
        .update(schema.overpayments)
        .set({ status: "closed", reason, updatedAt: now })
        .where(eq(schema.overpayments.id, row.id));
      audit.record({
        section: sectionOf(share.kind),
        action: "update",
        entityType: "overpayment",
        entityId: row.id,
        summaryRu: `Переплата ${whoRu(share)} по заказу ${label} закрыта: ${reason}${
          amount < 0 ? `; причитается больше выплаченного на ${formatMoney(-amount)}` : ""
        }`,
        diff: {
          before: { status: "open", amountCents: before },
          after: { status: "closed", paidCents: paid, owedCents: owed },
        },
      });
      lines.push({ id: row.id, ...share, paidCents: paid, amountCents: before, status: "closed" });
      continue;
    }
    if (amount !== before || paid !== Number(row.paidCents)) {
      await tx
        .update(schema.overpayments)
        .set({ amountCents: amount, paidCents: paid, updatedAt: now })
        .where(eq(schema.overpayments.id, row.id));
      audit.record({
        section: sectionOf(share.kind),
        action: "update",
        entityType: "overpayment",
        entityId: row.id,
        summaryRu: `Переплата ${whoRu(share)} по заказу ${label}: ${formatMoney(before)} → ${formatMoney(amount)} (выплачено ${formatMoney(paid)}, причитается ${formatMoney(owed)})`,
        diff: {
          before: { amountCents: before, paidCents: Number(row.paidCents) },
          after: { amountCents: amount, paidCents: paid, owedCents: owed },
        },
      });
    }
    lines.push({ id: row.id, ...share, paidCents: paid, amountCents: amount, status: "open" });
  }
  return lines;
}
