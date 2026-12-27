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
 *   снова») once nothing of it is overpaid. A withheld share gets back the part no longer owed
 *   (a plus line on the installer's next payout, a plus correction for the partner), and a waived
 *   one is lowered or closed the same way, with nothing to give back.
 * - `withholdOverpayment` / `waiveOverpayment` (S1c-2), the owner's decision on an open share:
 *   withheld from the installer's next payout that is still due (a `payout_adjustments` row
 *   below 0, the payout lowered by it; refused when that payout holds less, `PAYOUT_TOO_SMALL`),
 *   or from the partner by a correction below 0 on the order naming the overpayment (taken off
 *   at the partner's next payout); or waived, with a reason, and nothing else changes.
 *
 * Both run as the server, inside the caller's transaction, with the order row locked `FOR UPDATE`
 * and after the payouts and commissions (the lock order of the money path).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { shareOfShare } from "@/lib/margin-engine";
import { percentOf } from "@/lib/money";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { payModelTerms } from "@/server/margin/inputs";
import type { DroppedCommissions } from "@/server/partners/commissions";
import { loadPayoutRules, openPayout, type DroppedPay } from "@/server/payouts/accrual";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import { receivedOf } from "./received";

export interface OverpaymentLine {
  id: string;
  kind: "installer" | "partner";
  /** The installer, or the partner. */
  shareOf: string;
  name: string | null;
  paidCents: number;
  amountCents: number;
  status: "open" | "withheld" | "waived" | "closed";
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

export type OverpaymentErrorCode =
  "FORBIDDEN" | "NOT_FOUND" | "INVALID" | "STALE" | "NOT_OPEN" | "PAYOUT_TOO_SMALL";

/** The decision cannot be written as asked; nothing was written. */
export class OverpaymentError extends Error {
  readonly code: OverpaymentErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: OverpaymentErrorCode, message: string) {
    super(message);
    this.name = "OverpaymentError";
    this.code = code;
  }
}

export const OVERPAYMENT_REASON_MIN = 5;
export const OVERPAYMENT_REASON_MAX = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OverpaymentDecisionRequest {
  overpaymentId: string;
  reason: string;
  /** The amount the screen showed. */
  expectedAmountCents: number;
}

export interface DecidedOverpayment {
  overpaymentId: string;
  status: "withheld" | "waived";
  amountCents: number;
  /** Withheld from an installer: the payout it came off. */
  payoutId: string | null;
  /** Withheld from a partner: the correction that takes it off. */
  correctionId: string | null;
}

/** Owner only; then the order (the money path's first lock) and the overpayment, locked. */
async function openShare(tx: DbExecutor, actorId: string, request: OverpaymentDecisionRequest) {
  // The active owner only (as `assertOwner` of the ledger, which the worker cannot load: this
  // module is on the paying path through `onOrderPaid`); the writes are the server's.
  const [actor] = UUID.test(actorId)
    ? await tx
        .select({ role: schema.users.role, status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, actorId))
    : [];
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new OverpaymentError("FORBIDDEN", "Only the active owner decides on an overpayment");
  await setRowScope(tx, systemScope);
  const reason = request.reason.replace(/\s+/g, " ").trim();
  if (reason.length < OVERPAYMENT_REASON_MIN || reason.length > OVERPAYMENT_REASON_MAX)
    throw new OverpaymentError(
      "INVALID",
      `The reason takes ${OVERPAYMENT_REASON_MIN}–${OVERPAYMENT_REASON_MAX} characters`,
    );
  if (!UUID.test(request.overpaymentId)) throw new OverpaymentError("NOT_FOUND", "No such overpayment");
  const [found] = await tx
    .select({ orderId: schema.overpayments.orderId })
    .from(schema.overpayments)
    .where(eq(schema.overpayments.id, request.overpaymentId));
  if (!found) throw new OverpaymentError("NOT_FOUND", "No such overpayment");
  const [order] = await tx
    .select({ id: schema.orders.id, number: schema.orders.number })
    .from(schema.orders)
    .where(eq(schema.orders.id, found.orderId))
    .for("update");
  const [row] = await tx
    .select()
    .from(schema.overpayments)
    .where(eq(schema.overpayments.id, request.overpaymentId))
    .for("update");
  if (row.status !== "open")
    throw new OverpaymentError("NOT_OPEN", `Overpayment ${row.id} is ${row.status} already`);
  if (Number(row.amountCents) !== request.expectedAmountCents)
    throw new OverpaymentError("STALE", `Overpayment ${row.id} changed since the page was loaded`);
  const shareOf = (row.userId ?? row.partnerId)!;
  const [named] = await tx
    .execute<{ name: string }>(
      row.kind === "installer"
        ? sql`select name from users where id = ${shareOf}`
        : sql`select name from partners where id = ${shareOf}`,
    )
    .then((r) => r.rows);
  return { order: order!, row, reason, shareOf, name: named?.name ?? null };
}

/** A plus or minus line on the installer's next payout that is still due, the payout moved by it. */
async function adjustPayout(
  tx: DbExecutor,
  audit: AuditRecorder,
  person: { id: string; name: string },
  overpaymentId: string,
  amountCents: number,
  reason: string,
  actorId: string | null,
  now: Date,
  floor: boolean,
): Promise<string> {
  const rules = await loadPayoutRules(tx, now);
  const payout = await openPayout(tx, audit, person, localDate(now), rules);
  if (floor && payout.amountCents + amountCents < 0)
    throw new OverpaymentError(
      "PAYOUT_TOO_SMALL",
      `The next payout of ${person.name} holds ${payout.amountCents}, less than ${-amountCents}`,
    );
  const [line] = await tx
    .insert(schema.payoutAdjustments)
    .values({
      payoutId: payout.id,
      userId: person.id,
      overpaymentId,
      amountCents,
      reason,
      createdBy: actorId,
    })
    .returning({ id: schema.payoutAdjustments.id });
  await tx
    .update(schema.payouts)
    .set({ amountCents: sql`${schema.payouts.amountCents} + ${amountCents}`, updatedAt: now })
    .where(eq(schema.payouts.id, payout.id));
  audit.record({
    section: "finance",
    action: "create",
    entityType: "payout_adjustment",
    entityId: line!.id,
    summaryRu: `Выплата ${person.name}: ${amountCents < 0 ? "удержано" : "возвращено"} ${formatMoney(Math.abs(amountCents))} (${reason})`,
    diff: {
      after: {
        payoutId: payout.id,
        overpaymentId,
        amountCents,
        payoutCents: payout.amountCents + amountCents,
      },
    },
  });
  return payout.id;
}

/** A correction on the order naming the overpayment: below 0 withholds, above 0 gives back. */
async function correctPartner(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  partner: { id: string; name: string | null },
  overpaymentId: string,
  amountCents: number,
  reason: string,
  now: Date,
): Promise<string> {
  const [accrual] = await tx
    .select({ baseCents: schema.partnerCommissions.baseCents, rateBp: schema.partnerCommissions.rateBp })
    .from(schema.partnerCommissions)
    .where(
      and(
        eq(schema.partnerCommissions.orderId, order.id),
        eq(schema.partnerCommissions.partnerId, partner.id),
        eq(schema.partnerCommissions.kind, "accrual"),
        sql`${schema.partnerCommissions.status} <> 'cancelled'`,
      ),
    )
    .for("update");
  const values = {
    partnerId: partner.id,
    orderId: order.id,
    baseCents: Number(accrual?.baseCents ?? 0),
    rateBp: accrual?.rateBp ?? 0,
    amountCents,
    status: "accrued" as const,
    kind: "correction" as const,
    reason,
    overpaymentId,
    createdAt: now,
    updatedAt: now,
  };
  const [row] = await tx
    .insert(schema.partnerCommissions)
    .values(values)
    .returning({ id: schema.partnerCommissions.id });
  audit.record({
    section: "partners",
    action: "create",
    entityType: "partner_commission",
    entityId: row!.id,
    summaryRu: `Партнёр «${partner.name ?? "?"}», заказ ${orderNumber(order.number)}: ${amountCents < 0 ? "удержано" : "возвращено"} ${formatMoney(Math.abs(amountCents))} (${reason})`,
    diff: { after: { ...values, createdAt: now.toISOString(), updatedAt: now.toISOString() } },
  });
  return row!.id;
}

async function decide(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  share: Awaited<ReturnType<typeof openShare>>,
  status: "withheld" | "waived",
  now: Date,
): Promise<void> {
  const { row, reason, order } = share;
  await tx
    .update(schema.overpayments)
    .set({ status, decidedBy: actorId, decidedAt: now, reason, updatedAt: now })
    .where(eq(schema.overpayments.id, row.id));
  audit.record({
    section: row.kind === "installer" ? "finance" : "partners",
    action: "update",
    entityType: "overpayment",
    entityId: row.id,
    summaryRu: `Переплата ${whoRu({ kind: row.kind, name: share.name })} по заказу ${orderNumber(order.number)} ${formatMoney(Number(row.amountCents))}: ${status === "withheld" ? "удержать" : "простить"}. Причина: ${reason}`,
    diff: { before: { status: "open" }, after: { status, decidedBy: actorId, reason } },
  });
}

export async function withholdOverpayment(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: OverpaymentDecisionRequest,
  now: Date = new Date(),
): Promise<DecidedOverpayment> {
  const share = await openShare(tx, actorId, request);
  const { row, order, reason, shareOf, name } = share;
  const amount = Number(row.amountCents);
  const why = `переплата по заказу ${orderNumber(order.number)}: ${reason}`;
  let payoutId: string | null = null;
  let correctionId: string | null = null;
  if (row.kind === "installer")
    payoutId = await adjustPayout(
      tx,
      audit,
      { id: shareOf, name: name ?? "монтажник" },
      row.id,
      -amount,
      why,
      actorId,
      now,
      true,
    );
  else
    correctionId = await correctPartner(tx, audit, order, { id: shareOf, name }, row.id, -amount, why, now);
  await decide(tx, audit, actorId, share, "withheld", now);
  return { overpaymentId: row.id, status: "withheld", amountCents: amount, payoutId, correctionId };
}

export async function waiveOverpayment(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: OverpaymentDecisionRequest,
  now: Date = new Date(),
): Promise<DecidedOverpayment> {
  const share = await openShare(tx, actorId, request);
  await decide(tx, audit, actorId, share, "waived", now);
  return {
    overpaymentId: share.row.id,
    status: "waived",
    amountCents: Number(share.row.amountCents),
    payoutId: null,
    correctionId: null,
  };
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
    .where(
      and(
        eq(schema.overpayments.orderId, order.id),
        inArray(schema.overpayments.status, ["open", "withheld", "waived"]),
      ),
    )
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
    // A withheld share gets back what is no longer overpaid: nothing else would pay it again.
    const giveBack = row.status === "withheld" ? before - Math.max(amount, 0) : 0;
    if (giveBack > 0) {
      const why = `переплата по заказу ${label} больше не причитается: заказ оплачен снова`;
      if (row.kind === "installer")
        await adjustPayout(
          tx,
          audit,
          { id: shareOf, name: share.name ?? "монтажник" },
          row.id,
          giveBack,
          why,
          null,
          now,
          false,
        );
      else
        await correctPartner(tx, audit, order, { id: shareOf, name: share.name }, row.id, giveBack, why, now);
    }
    if (amount <= 0) {
      const reason =
        row.status === "withheld"
          ? "заказ оплачен снова: удержанное возвращено"
          : "заказ оплачен снова: ничего не переплачено";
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
          before: { status: row.status, amountCents: before },
          after: { status: "closed", targetCents: target, givenBackCents: giveBack },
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
        diff: {
          before: { amountCents: before },
          after: { amountCents: amount, targetCents: target, givenBackCents: giveBack },
        },
      });
    }
    lines.push({
      id: row.id,
      kind: row.kind,
      shareOf,
      name: share.name,
      paidCents: paid,
      amountCents: amount,
      status: row.status,
    });
  }
  return lines;
}
