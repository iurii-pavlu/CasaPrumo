/**
 * Overpayments (S1c; docs/plans/s1-refunds.md § "Overpayments", the owner's rule 3 of
 * 22/12/2026): an installer's pay or a partner's commission already paid out for an order that
 * no longer owes it. The unpaid shares go by themselves (`unpayOrder`); what was paid out stays
 * where it is and becomes overpayment rows, for the owner to withhold or waive.
 *
 * Every figure is read again from the rows, never carried over:
 *
 * - **Paid** for a share: an installer's accruals for the order (in any payout: once the order is not paid only those already paid out are left); a
 *   partner's live rows for the order (accrual, top-ups, the automatic refund corrections and the
 *   owner's own corrections, paid or kept), leaving out the lines that withhold or give back an
 *   overpayment.
 * - **Owed**: nothing while the order is not paid; once it is paid, the installer's accrual at its
 *   own pay model and share of the order, and the partner's rate of the money received (at most
 *   the amount) plus the owner's own live corrections, which stay his.
 * - **Overpaid** = paid − owed. A share has at most one open row; the owner's decisions (withheld,
 *   waived) stand beside it and only ever go down. The open row holds overpaid − withheld −
 *   waived. When overpaid falls, the open row goes first, then what was withheld is given back (a
 *   plus line on the installer's next payout, a plus correction for the partner), then what was
 *   waived is lowered.
 *
 * - `recordOverpayments`, from `unpayOrder`, and `recomputeOverpayments`, from `onOrderPaid` and
 *   when money comes after a hand mark (`afterLateMoney`): each share of the order is settled by
 *   that rule (`settleShare`).
 * - `withholdOverpayment` / `waiveOverpayment` (S1c-2), the owner's decision on an open row:
 *   withheld from the installer's earliest payout that is still due and holds it (a
 *   `payout_adjustments` line below 0; `PAYOUT_TOO_SMALL` when none does), or from the partner by
 *   a correction below 0 on the order naming the overpayment; or waived, with a reason.
 *
 * All run as the server, inside the caller's transaction, with the order row locked `FOR UPDATE`
 * and after the payouts and commissions (the lock order of the money path). Shares are settled
 * installer by installer in user-id order, the order in which the accrual locks their payouts.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { shareOfShare } from "@/lib/margin-engine";
import { percentOf } from "@/lib/money";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { payModelTerms } from "@/server/margin/inputs";
import type { DroppedCommissions } from "@/server/partners/commissions";
import { loadPayoutRules, openPayout, type DroppedPay } from "@/server/payouts/accrual";
import {
  addPayoutLine,
  lockDuePayouts,
  lowerDecided,
  payoutForLine,
  withheldOn,
} from "@/server/payouts/withholdings";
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
        ? // Every accrual for the order, whatever its payout: once an order is no longer paid only
          // those in paid payouts are left (`dropOrderPay`), and an undone payout's accrual stays
          // payable, so it still counts (S1c-3).
          sql`select coalesce(sum(amount_cents), 0) as cents from payout_accruals
               where order_id = ${orderId} and user_id = ${share.shareOf}`
        : sql`select coalesce(sum(amount_cents), 0) as cents from partner_commissions
               where order_id = ${orderId} and partner_id = ${share.shareOf} and status <> 'cancelled'
                 and overpayment_id is null`,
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
             and refund_id is null and overpayment_id is null and status <> 'cancelled'`,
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

type Row = typeof schema.overpayments.$inferSelect;
const sum = (rows: Row[]) => rows.reduce((total, r) => total + Number(r.amountCents), 0);

/** A plus line for the installer (next due payout) or a plus correction for the partner. */
async function giveBack(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  row: Row,
  share: Share,
  cents: number,
  reason: string,
  now: Date,
): Promise<void> {
  if (row.kind === "installer") {
    const person = { id: share.shareOf, name: share.name ?? "монтажник" };
    const line = (payout: { id: string; amountCents: number }, amountCents: number) =>
      addPayoutLine(
        tx,
        audit,
        {
          payoutId: payout.id,
          payoutCents: payout.amountCents,
          person,
          overpaymentId: row.id,
          amountCents,
          reason,
          actorId: null,
        },
        now,
      );
    // First on the payouts that still carry the withholding while they are due, so that the lines
    // on a due payout always add up to what stays withheld there; the rest (withheld from a payout
    // already paid) on the earliest one still due.
    let rest = cents;
    for (const carrier of await withheldOn(tx, row.id)) {
      if (rest <= 0) break;
      const part = Math.min(rest, carrier.withheldCents);
      await line(carrier, part);
      rest -= part;
    }
    if (rest > 0)
      await line(
        (await payoutForLine(tx, person.id, 0)) ??
          (await openPayout(tx, audit, person, localDate(now), await loadPayoutRules(tx, now))),
        rest,
      );
  } else await correctPartner(tx, audit, order, share, row.id, cents, reason, now);
  await lowerDecided(tx, audit, row, cents, reason, now);
}

/** A correction on the order naming the overpayment: below 0 withholds, above 0 gives back. */
async function correctPartner(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  partner: Pick<Share, "shareOf" | "name">,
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
        eq(schema.partnerCommissions.partnerId, partner.shareOf),
        eq(schema.partnerCommissions.kind, "accrual"),
        sql`${schema.partnerCommissions.status} <> 'cancelled'`,
      ),
    )
    .for("update");
  const values = {
    partnerId: partner.shareOf,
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

/** One share of the order brought in line with the rule above; returns its open row, if any. */
async function settleShare(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number; status: string; finalAmountCents: number | null },
  share: Share,
  source: { paymentId: string; refundId: string | null } | null,
  whyRu: string,
  now: Date,
): Promise<OverpaymentLine | null> {
  const label = orderNumber(order.number);
  const rows = await tx
    .select()
    .from(schema.overpayments)
    .where(
      and(
        eq(schema.overpayments.orderId, order.id),
        eq(schema.overpayments.kind, share.kind),
        eq(shareColumn(share.kind), share.shareOf),
        inArray(schema.overpayments.status, ["open", "withheld", "waived"]),
      ),
    )
    .orderBy(desc(schema.overpayments.createdAt), desc(schema.overpayments.id))
    .for("update");
  const open = rows.find((r) => r.status === "open") ?? null;
  const withheld = rows.filter((r) => r.status === "withheld");
  const waived = rows.filter((r) => r.status === "waived");
  const owed = await owedOf(tx, order, share);
  if (owed === null) {
    // Nothing tells what the share is owed now: its rows stay as they are, and the order says why.
    if (rows.length > 0)
      audit.record({
        section: sectionOf(share.kind),
        action: "update",
        entityType: "order",
        entityId: order.id,
        summaryRu: `Заказ ${label}: переплату ${whoRu(share)} не пересчитать (нет модели оплаты или доли в заказе), она ждёт решения владельца`,
        diff: { after: { overpaymentIds: rows.map((r) => r.id) } },
      });
    return open && line(open, share, "open");
  }
  const paid = await paidOf(tx, order.id, share);
  const overpaid = Math.max(0, paid - owed);
  const decided = sum(withheld) + sum(waived);
  const want = Math.max(0, overpaid - decided);

  if (want > 0) {
    // The event names the row only when it is new or the event raised it: a row it leaves as it was,
    // or lowers, keeps the payment and the refund that made it (a discount is not the cause of an
    // older overpayment it does not touch).
    const names = source && (!open || want > Number(open.amountCents));
    const values = {
      paidCents: paid,
      amountCents: want,
      updatedAt: now,
      ...(names ? source : {}),
    };
    let id: string;
    if (open) {
      if (Number(open.amountCents) === want && Number(open.paidCents) === paid)
        return line(open, share, "open");
      await tx.update(schema.overpayments).set(values).where(eq(schema.overpayments.id, open.id));
      id = open.id;
    } else {
      const from = source ?? { paymentId: rows[0]!.paymentId, refundId: rows[0]!.refundId };
      const [row] = await tx
        .insert(schema.overpayments)
        .values({
          ...values,
          ...from,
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
      action: open ? "update" : "create",
      entityType: "overpayment",
      entityId: id,
      summaryRu:
        order.status === "paid"
          ? `Переплата ${whoRu(share)} по заказу ${label}: ${formatMoney(open ? Number(open.amountCents) : 0)} → ${formatMoney(want)} (выплачено ${formatMoney(paid)}, причитается ${formatMoney(owed)}${decided > 0 ? `, уже решено ${formatMoney(decided)}` : ""})`
          : `Переплата ${whoRu(share)} по заказу ${label}: ${formatMoney(want)} уже выплачено, а заказ больше не оплачен (${whyRu}). Ждёт решения владельца: удержать или простить`,
      diff: {
        before: open ? { amountCents: Number(open.amountCents), paidCents: Number(open.paidCents) } : null,
        after: { status: "open", paidCents: paid, owedCents: owed, decidedCents: decided, amountCents: want },
      },
    });
    return {
      id,
      kind: share.kind,
      shareOf: share.shareOf,
      name: share.name,
      paidCents: paid,
      amountCents: want,
      status: "open",
    };
  }

  if (open) {
    const reason =
      order.status === "paid"
        ? "заказ оплачен снова: ничего не переплачено"
        : "выплаченное по заказу уменьшилось: ничего не переплачено";
    await tx
      .update(schema.overpayments)
      .set({ status: "closed", reason, updatedAt: now })
      .where(eq(schema.overpayments.id, open.id));
    audit.record({
      section: sectionOf(share.kind),
      action: "update",
      entityType: "overpayment",
      entityId: open.id,
      summaryRu: `Переплата ${whoRu(share)} по заказу ${label} закрыта: ${reason}${
        paid < owed ? `; причитается больше выплаченного на ${formatMoney(owed - paid)}` : ""
      }`,
      diff: {
        before: { status: "open", amountCents: Number(open.amountCents) },
        after: { status: "closed", paidCents: paid, owedCents: owed },
      },
    });
  }
  // Overpaid fell below what the owner decided: give back what was withheld, then lower the waiver.
  let excess = decided - overpaid;
  const backRu =
    order.status === "paid"
      ? "заказ оплачен снова: удержанное возвращено"
      : `переплата по заказу ${label} больше не причитается`;
  const waivedRu =
    order.status === "paid"
      ? "заказ оплачен снова: прощать больше нечего"
      : `переплата по заказу ${label} больше не причитается`;
  for (const row of withheld) {
    if (excess <= 0) break;
    const part = Math.min(excess, Number(row.amountCents));
    await giveBack(tx, audit, order, row, share, part, backRu, now);
    excess -= part;
  }
  for (const row of waived) {
    if (excess <= 0) break;
    const part = Math.min(excess, Number(row.amountCents));
    await lowerDecided(tx, audit, row, part, waivedRu, now);
    excess -= part;
  }
  return null;
}

function line(row: Row, share: Share, status: "open" | "closed"): OverpaymentLine {
  return {
    id: row.id,
    kind: row.kind,
    shareOf: share.shareOf,
    name: share.name,
    paidCents: Number(row.paidCents),
    amountCents: Number(row.amountCents),
    status,
  };
}

/** The order's shares that have rows not closed yet, installers by user id first. */
async function sharesWithRows(tx: DbExecutor, orderId: string): Promise<Share[]> {
  const rows = await tx
    .selectDistinct({
      kind: schema.overpayments.kind,
      userId: schema.overpayments.userId,
      partnerId: schema.overpayments.partnerId,
    })
    .from(schema.overpayments)
    .where(
      and(
        eq(schema.overpayments.orderId, orderId),
        inArray(schema.overpayments.status, ["open", "withheld", "waived"]),
      ),
    );
  return rows.map((r) => ({ kind: r.kind, shareOf: (r.userId ?? r.partnerId)!, name: null }));
}

async function settleAll(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  extra: Share[],
  source: { paymentId: string; refundId: string | null } | null,
  whyRu: string,
  now: Date,
): Promise<OverpaymentLine[]> {
  const byKey = new Map<string, Share>();
  for (const share of [...extra, ...(await sharesWithRows(tx, order.id))])
    if (!byKey.has(`${share.kind}:${share.shareOf}`)) byKey.set(`${share.kind}:${share.shareOf}`, share);
  if (byKey.size === 0) return [];
  const [state] = await tx
    .select({ status: schema.orders.status, finalAmountCents: schema.orders.finalAmountCents })
    .from(schema.orders)
    .where(eq(schema.orders.id, order.id));
  const shares = [...byKey.values()].sort((a, b) =>
    a.kind === b.kind ? a.shareOf.localeCompare(b.shareOf) : a.kind === "installer" ? -1 : 1,
  );
  // The installers' due payouts before any overpayment row: one lock order with a payout losing
  // pay (`releaseWithholdings`) and with the owner's decision.
  await lockDuePayouts(
    tx,
    shares.filter((s) => s.kind === "installer").map((s) => s.shareOf),
  );
  const lines: OverpaymentLine[] = [];
  for (const share of shares) {
    share.name ??= await nameOf(tx, share);
    const open = await settleShare(tx, audit, { ...order, ...state! }, share, source, whyRu, now);
    if (open) lines.push(open);
  }
  return lines;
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
  const extra: Share[] = shares.pay.paid.map((p) => ({ kind: "installer", shareOf: p.userId, name: p.name }));
  if (shares.commissions.partnerId)
    extra.push({
      kind: "partner",
      shareOf: shares.commissions.partnerId,
      name: shares.commissions.partnerName,
    });
  return settleAll(tx, audit, order, extra, source, whyRu, now);
}

/**
 * The partner's share of an order brought up to date after the owner corrects or cancels one of its
 * commission rows (S1c-2: the open row must show what is overpaid now, before anyone decides on it).
 * Call with the order locked and its commission rows written.
 */
export async function recomputePartnerOverpayment(
  tx: DbExecutor,
  audit: AuditRecorder,
  orderId: string,
  now: Date,
): Promise<void> {
  const [order] = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      finalAmountCents: schema.orders.finalAmountCents,
    })
    .from(schema.orders)
    .where(eq(schema.orders.id, orderId));
  if (!order) return;
  for (const share of (await sharesWithRows(tx, orderId)).filter((s) => s.kind === "partner")) {
    share.name = await nameOf(tx, share);
    await settleShare(tx, audit, order, share, null, "комиссия партнёра изменена", now);
  }
}

/**
 * A paid order lowered with a refund (S1c-4): its shares already paid out stay as paid, and what
 * of them the new amount no longer owes becomes an overpayment, named after the refund. Call after
 * the order's amount, its due accruals and the partner's correction are written.
 */
export async function recordPaidOutShares(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  source: { paymentId: string; refundId: string | null },
  whyRu: string,
  now: Date,
): Promise<OverpaymentLine[]> {
  const rows = await tx.execute<{ kind: "installer" | "partner"; share_of: string }>(
    sql`select distinct 'installer' as kind, a.user_id as share_of from payout_accruals a
          join payouts p on p.id = a.payout_id
         where a.order_id = ${order.id} and p.status <> 'due'
        union
        select distinct 'partner', c.partner_id from partner_commissions c
         where c.order_id = ${order.id} and c.status = 'paid'`,
  );
  const extra: Share[] = rows.rows.map((r) => ({ kind: r.kind, shareOf: r.share_of, name: null }));
  if (extra.length === 0) return [];
  return settleAll(tx, audit, order, extra, source, whyRu, now);
}

export async function recomputeOverpayments(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: { id: string; number: number },
  now: Date,
): Promise<OverpaymentLine[]> {
  return settleAll(tx, audit, order, [], null, "заказ оплачен", now);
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

/** Owner only; then the order (the money path's first lock) and the open row, locked. */
async function openShare(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: OverpaymentDecisionRequest,
  now: Date,
) {
  // The active owner only (as the ledger's `assertOwner`, which the worker cannot load: this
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
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      finalAmountCents: schema.orders.finalAmountCents,
    })
    .from(schema.orders)
    .where(eq(schema.orders.id, found.orderId))
    .for("update");
  const [seen] = await tx
    .select()
    .from(schema.overpayments)
    .where(eq(schema.overpayments.id, request.overpaymentId));
  if (seen!.status !== "open")
    throw new OverpaymentError("NOT_OPEN", `Overpayment ${seen!.id} is ${seen!.status} already`);
  const share: Share = { kind: seen!.kind, shareOf: (seen!.userId ?? seen!.partnerId)!, name: null };
  share.name = await nameOf(tx, share);
  // The person's due payouts, then the share brought up to date from its rows under the locks
  // (paid and owed read again), then the row as it stands: the amount shown must still be it.
  if (share.kind === "installer") await lockDuePayouts(tx, [share.shareOf]);
  await settleShare(tx, audit, order!, share, null, "заказ не оплачен", now);
  const [row] = await tx
    .select()
    .from(schema.overpayments)
    .where(eq(schema.overpayments.id, request.overpaymentId))
    .for("update");
  if (row!.status !== "open" || Number(row!.amountCents) !== request.expectedAmountCents)
    throw new OverpaymentError("STALE", `Overpayment ${row!.id} changed since the page was loaded`);
  return { order: order!, row: row!, reason, share };
}

async function decide(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  decision: Awaited<ReturnType<typeof openShare>>,
  status: "withheld" | "waived",
  now: Date,
): Promise<void> {
  const { row, reason, order, share } = decision;
  await tx
    .update(schema.overpayments)
    .set({ status, decidedBy: actorId, decidedAt: now, reason, updatedAt: now })
    .where(eq(schema.overpayments.id, row.id));
  audit.record({
    section: sectionOf(row.kind),
    action: "update",
    entityType: "overpayment",
    entityId: row.id,
    summaryRu: `Переплата ${whoRu(share)} по заказу ${orderNumber(order.number)} ${formatMoney(Number(row.amountCents))}: ${status === "withheld" ? "удержать" : "простить"}. Причина: ${reason}`,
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
  const decision = await openShare(tx, audit, actorId, request, now);
  const { row, order, reason, share } = decision;
  const amount = Number(row.amountCents);
  let payoutId: string | null = null;
  let correctionId: string | null = null;
  if (row.kind === "installer") {
    const person = { id: share.shareOf, name: share.name ?? "монтажник" };
    // The earliest payout still due that holds it; else this month's, if it holds enough.
    let payout = await payoutForLine(tx, person.id, amount);
    if (!payout) {
      const current = await openPayout(tx, audit, person, localDate(now), await loadPayoutRules(tx, now));
      if (current.amountCents < amount)
        throw new OverpaymentError(
          "PAYOUT_TOO_SMALL",
          `No payout of ${person.name} that is still due holds ${amount}`,
        );
      payout = current;
    }
    await addPayoutLine(
      tx,
      audit,
      {
        payoutId: payout.id,
        payoutCents: payout.amountCents,
        person,
        overpaymentId: row.id,
        amountCents: -amount,
        reason,
        actorId,
      },
      now,
    );
    payoutId = payout.id;
  } else correctionId = await correctPartner(tx, audit, order, share, row.id, -amount, reason, now);
  await decide(tx, audit, actorId, decision, "withheld", now);
  return { overpaymentId: row.id, status: "withheld", amountCents: amount, payoutId, correctionId };
}

export async function waiveOverpayment(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: OverpaymentDecisionRequest,
  now: Date = new Date(),
): Promise<DecidedOverpayment> {
  const decision = await openShare(tx, audit, actorId, request, now);
  await decide(tx, audit, actorId, decision, "waived", now);
  return {
    overpaymentId: decision.row.id,
    status: "waived",
    amountCents: Number(decision.row.amountCents),
    payoutId: null,
    correctionId: null,
  };
}
