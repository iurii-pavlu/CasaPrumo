/**
 * Refunds from the bank's record (S1d, the owner's rules of 22/12/2026, design
 * `docs/plans/s1-refunds.md`, delivery item 4, rule 5 and § "One refund, two
 * sources"). The booking of a Pix (`bookReceivedPix`, every webhook delivery
 * and reconcile run) reads the bank's refunds of that Pix; each devolução in
 * state `DEVOLVIDO` that has no row yet becomes money that went back:
 *
 * - a `payment_refunds` row (`source` bank, `bank_refund_id` the devolução's id,
 *   unique for that Pix, so a repeat books nothing), on the bank's time of the
 *   devolução (`horario`), or the moment the record was read when the bank sent
 *   none; never before the Pix nor after now;
 * - its minus line in the books (income below 0, the category of the Pix's own
 *   income row, on the São Paulo day of the devolução), as the owner's refund;
 * - the order's decision (rule 2): `none`, set by the server, when there is
 *   nothing to decide (a Pix on no order, money above the order's amount, an
 *   order that no longer takes money); otherwise none yet: the refund waits for
 *   the owner («Возврат: решите, что с заказом», the nightly books check lists
 *   it after 7 days).
 *
 * `EM_PROCESSAMENTO` stays only reported (B-24a, S2), `NAO_REALIZADO` is
 * nothing; both are booked when the bank later reports them `DEVOLVIDO`.
 *
 * A devolução that does not fit (the payment's live refunds and this one would
 * be more than the Pix: the owner typed the same money as an ordinary refund,
 * or a devolução by mistake) never stops the booking: it gets no row, a waiting
 * `payment_refund_clashes` row keeps it, the journal says why
 * (`refund_reported` with `clash`) and the owner gets the urgent message. It
 * waits until it fits: every later read of the Pix tries it again (S1d-2:
 * `cancelRefund` reads the Pix from the bank by its EndToEndId when the owner
 * cancels the typed refund, and the reconcile run reads the Pix of waiting
 * clashes), and the one that fits is booked and its clash row closed.
 *
 * The order's state (`applyBankRefunds`) follows its received money, as for an
 * undecided refund: a paid order that no longer holds its amount waits for the
 * money again as with `await_payment` (its `paid_at` and unpaid shares go,
 * `unpayOrder`), a partly paid one waits for more, an order whose «оплачено
 * вручную» mark is set keeps it and stays paid (the owner decides). The QR of
 * an order that still waits is left at the bank: the booking makes no bank
 * call, a payment of it is booked as usual, and the owner's decision (or the
 * next Finish) makes the new one.
 *
 * A Pix on no order that the bank gives back in full also leaves the unmatched
 * inbox: the server closes its row with no person, naming the bank's refund
 * (S1d-4, migration `0046`).
 *
 * Called by the booking, inside its transaction, with the Pix's EndToEndId
 * lock held and the `system` row scope; the order row is locked `FOR UPDATE`
 * before the payment, as everywhere.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { formatMoney } from "@/lib/format";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { queueNotification } from "@/server/notifications/outbox";
import { localDate, orderNumber } from "@/server/repositories/db/shared";
import type { BotLocale } from "@/server/telegram";
import { receivedOf } from "./received";
import type { PixRefund, ReceivedPix } from "./types";
import { unpayOrder, type UnpaidOrder } from "./unpay";

/** The only bank state that means the money went back. */
export const REFUNDED = "DEVOLVIDO";

/** Orders whose money a refund can change; any other order takes no decision (`none`). */
const TAKES_MONEY = ["job_scheduled", "awaiting_payment", "partially_paid", "paid"] as const;
type TakesMoney = (typeof TAKES_MONEY)[number];

const STATUS_RU: Record<TakesMoney, string> = {
  job_scheduled: "монтаж запланирован",
  awaiting_payment: "ждёт оплату",
  partially_paid: "оплачен частично",
  paid: "оплачен",
};

export interface BookedBankRefund {
  refundId: string;
  bankRefundId: string;
  amountCents: number;
  /** `none` when nothing is to decide; null while the refund waits for the owner. */
  orderAction: "none" | null;
}

export interface BankRefundsBooked {
  booked: BookedBankRefund[];
  /** Devoluções that did not fit, kept waiting (`payment_refund_clashes`), this call only. */
  clashes: number;
  /** Waiting clashes that fit now and were booked (S1d-2), among `booked`. */
  resolved: number;
  /** Waiting clashes that still do not fit (kept, told before). */
  stillWaiting: number;
}

export interface PaymentForRefunds {
  id: string;
  amountCents: number;
  paidAt: Date;
  orderId: string | null;
}

export interface OrderForRefunds {
  id: string;
  number: number;
  cityId: string;
  status: string;
  finalAmountCents: number | null;
}

async function liveRefundsOf(tx: DbExecutor, paymentId: string): Promise<number> {
  const [row] = await tx
    .select({ cents: sql<string>`coalesce(sum(${schema.paymentRefunds.amountCents}), 0)::text` })
    .from(schema.paymentRefunds)
    .where(and(eq(schema.paymentRefunds.paymentId, paymentId), isNull(schema.paymentRefunds.reversedAt)));
  return Number(row?.cents ?? 0);
}

/** The devolução's instant: the bank's time when it sent one, kept between the Pix and now. */
function refundedAtOf(refund: PixRefund, paidAt: Date, now: Date): Date {
  const at = refund.refundedAt ?? now;
  if (at.getTime() > now.getTime()) return now;
  return at.getTime() < paidAt.getTime() ? paidAt : at;
}

const clashText = (
  c: { amountCents: number; paidCents: number; liveCents: number; orderNumber: string | null },
  locale: BotLocale,
): string =>
  locale === "ru"
    ? `Casa Prumo: банк вернул ${formatMoney(c.amountCents)} по Pix на ${formatMoney(c.paidCents)}${
        c.orderNumber ? `, заказ ${c.orderNumber}` : ", Pix без заказа"
      }, а возвраты по этому платежу уже ${formatMoney(c.liveCents)}: проверьте. Если вы записали этот возврат вручную, отмените свою запись: панель сразу запишет возврат банка.`
    : `Casa Prumo: o banco devolveu ${formatMoney(c.amountCents)} do Pix de ${formatMoney(c.paidCents)}${
        c.orderNumber ? `, pedido ${c.orderNumber}` : ", Pix sem pedido"
      }, mas as devoluções deste pagamento já somam ${formatMoney(c.liveCents)}: confira. Se você registrou esta devolução à mão, cancele o seu registro: o painel registra a do banco na hora.`;

/**
 * Writes the rows of the `DEVOLVIDO` refunds of `pix` that have none yet (and
 * do not wait as clashes already): refund rows with their minus lines, or
 * waiting clash rows. The order's state is the caller's (`applyBankRefunds`,
 * or the first booking of a Pix, which computes it from received money after
 * this). `order` is the payment's order, locked `FOR UPDATE` by the caller.
 */
export async function bookBankRefunds(
  tx: DbExecutor,
  audit: AuditRecorder,
  pix: ReceivedPix,
  payment: PaymentForRefunds,
  order: OrderForRefunds | null,
  now: Date,
): Promise<BankRefundsBooked> {
  const result: BankRefundsBooked = { booked: [], clashes: 0, resolved: 0, stillWaiting: 0 };
  const refunded = pix.refunds.filter((r) => r.status === REFUNDED);
  if (refunded.length === 0) return result;
  const ids = refunded.map((r) => r.id);
  // By this payment: a devolução's id is chosen by whoever asks for it, so it is unique per Pix only.
  // One query after the other on the transaction's connection.
  const rows = await tx
    .select({ bankRefundId: schema.paymentRefunds.bankRefundId })
    .from(schema.paymentRefunds)
    .where(
      and(eq(schema.paymentRefunds.paymentId, payment.id), inArray(schema.paymentRefunds.bankRefundId, ids)),
    );
  const waiting = await tx
    .select({ id: schema.paymentRefundClashes.id, bankRefundId: schema.paymentRefundClashes.bankRefundId })
    .from(schema.paymentRefundClashes)
    .where(
      and(
        eq(schema.paymentRefundClashes.paymentId, payment.id),
        inArray(schema.paymentRefundClashes.bankRefundId, ids),
        isNull(schema.paymentRefundClashes.resolvedAt),
      ),
    );
  const done = new Set(rows.map((r) => r.bankRefundId));
  // A waiting clash is tried again each time the Pix is read (S1d-2): it is booked once it fits.
  const open = new Map(waiting.map((c) => [c.bankRefundId, c.id]));
  const fresh = refunded.filter((r) => !done.has(r.id));
  if (fresh.length === 0) return result;

  // The payment row under lock: two writers of one payment's refunds go one after the other.
  const [locked] = await tx
    .select({ status: schema.payments.status, orderId: schema.payments.orderId })
    .from(schema.payments)
    .where(eq(schema.payments.id, payment.id))
    .for("update");
  const label = order ? orderNumber(order.number) : null;
  const [paymentLine] = await tx
    .select({ category: schema.ledgerEntries.category, cityId: schema.ledgerEntries.cityId })
    .from(schema.ledgerEntries)
    .where(and(eq(schema.ledgerEntries.paymentId, payment.id), isNull(schema.ledgerEntries.deletedAt)));
  let live = await liveRefundsOf(tx, payment.id);
  let received = order ? (await receivedOf(tx, order.id)).receivedCents : 0;

  for (const refund of fresh) {
    const fits = locked?.status === "confirmed" && live + refund.amountCents <= payment.amountCents;
    const clashId = open.get(refund.id) ?? null;
    if (!fits) {
      if (clashId) result.stillWaiting += 1;
      else {
        await keepClash(tx, audit, pix, payment, label, refund, live, locked?.status ?? "missing", now);
        result.clashes += 1;
      }
      continue;
    }
    const refundedAt = refundedAtOf(refund, payment.paidAt, now);
    received -= refund.amountCents;
    // Nothing to decide on no order, on an order that no longer takes money, or when the order
    // still holds its amount after this refund (money above it went back).
    const decides =
      order !== null &&
      order.finalAmountCents !== null &&
      (TAKES_MONEY as readonly string[]).includes(order.status) &&
      received < order.finalAmountCents;
    const orderAction = decides ? null : ("none" as const);
    const [row] = await tx
      .insert(schema.paymentRefunds)
      .values({
        paymentId: payment.id,
        orderId: order?.id ?? null,
        amountCents: refund.amountCents,
        refundedAt,
        source: "bank",
        bankRefundId: refund.id,
        orderAction,
      })
      .returning({ id: schema.paymentRefunds.id });
    live += refund.amountCents;
    audit.record({
      section: "finance",
      action: "create",
      entityType: "payment_refund",
      entityId: row.id,
      summaryRu: `Банк вернул клиенту ${formatMoney(refund.amountCents)} по Pix на ${formatMoney(payment.amountCents)} ${
        label ? `заказа ${label}` : "без заказа"
      }: записано как возврат. ${orderAction === null ? "Решение по заказу ждёт владельца" : "Решение по заказу не нужно"}`,
      diff: {
        after: {
          paymentId: payment.id,
          orderId: order?.id ?? null,
          e2eId: pix.e2eId,
          amountCents: refund.amountCents,
          refundedAt: refundedAt.toISOString(),
          bankTime: refund.refundedAt !== undefined,
          orderAction,
          liveRefundsCents: live,
        },
      },
    });
    const description = label
      ? `Возврат клиенту · заказ ${label} · Pix (банк)`
      : "Возврат клиенту · Pix без заказа (банк)";
    const minus = {
      type: "income" as const,
      category: paymentLine?.category ?? ("services" as const),
      amountCents: -refund.amountCents,
      date: localDate(refundedAt),
      method: "pix" as const,
      description,
      orderId: order?.id ?? null,
      refundId: row.id,
      cityId: order?.cityId ?? paymentLine?.cityId ?? null,
    };
    const [entry] = await tx
      .insert(schema.ledgerEntries)
      .values(minus)
      .returning({ id: schema.ledgerEntries.id });
    audit.record({
      section: "finance",
      action: "create",
      entityType: "ledger_entry",
      entityId: entry.id,
      summaryRu: `Доход −${formatMoney(refund.amountCents)}: ${description}`,
      diff: { after: minus },
    });
    if (clashId) {
      await tx
        .update(schema.paymentRefundClashes)
        .set({ resolvedAt: now, resolvedRefundId: row.id, updatedAt: now })
        .where(eq(schema.paymentRefundClashes.id, clashId));
      audit.record({
        section: "finance",
        action: "update",
        entityType: "payment_refund_clash",
        entityId: clashId,
        summaryRu: `Возврат банка ${formatMoney(refund.amountCents)} по Pix ${
          label ? `заказа ${label}` : "без заказа"
        } теперь сходится с возвратами платежа: записан`,
        diff: { before: { resolvedAt: null }, after: { resolvedAt: now.toISOString(), refundId: row.id } },
      });
      result.resolved += 1;
    }
    result.booked.push({
      refundId: row.id,
      bankRefundId: refund.id,
      amountCents: refund.amountCents,
      orderAction,
    });
  }
  // A Pix on no order that the bank gave back in full has nothing left to match (S1d-4).
  const last = result.booked.at(-1);
  if (!order && last && live === payment.amountCents) await closeInbox(tx, audit, payment, last, now);
  return result;
}

/**
 * Closes the inbox row of a Pix on no order that the bank gave back in full, as the server: no
 * person, the bank's refund that completed it named (`resolved_refund_id`; a database trigger
 * accepts only a live bank refund of this same Pix). The journal entry is the booking's: its actor
 * is the webhook or the job, or the owner when their cancelled refund led to the reread (S1d-2).
 */
async function closeInbox(
  tx: DbExecutor,
  audit: AuditRecorder,
  payment: PaymentForRefunds,
  refund: BookedBankRefund,
  now: Date,
): Promise<void> {
  const note = `банк вернул клиенту целиком (${formatMoney(payment.amountCents)})`;
  const [row] = await tx
    .update(schema.unmatchedPayments)
    .set({
      resolvedAt: now,
      resolvedBy: null,
      resolvedRefundId: refund.refundId,
      resolutionNote: note,
      updatedAt: now,
    })
    .where(
      and(eq(schema.unmatchedPayments.paymentId, payment.id), isNull(schema.unmatchedPayments.resolvedAt)),
    )
    .returning({ id: schema.unmatchedPayments.id });
  if (!row) return;
  audit.record({
    section: "finance",
    action: "update",
    entityType: "unmatched_payment",
    entityId: row.id,
    summaryRu: `Pix без заказа закрыт системой: ${note}`,
    diff: {
      before: { resolvedAt: null },
      after: {
        resolvedAt: now.toISOString(),
        resolvedBy: null,
        resolvedRefundId: refund.refundId,
        resolutionNote: note,
      },
    },
  });
}

/** A devolução that does not fit: a waiting row, the journal's reason and the owner's urgent message. */
async function keepClash(
  tx: DbExecutor,
  audit: AuditRecorder,
  pix: ReceivedPix,
  payment: PaymentForRefunds,
  label: string | null,
  refund: PixRefund,
  live: number,
  paymentStatus: string,
  now: Date,
): Promise<void> {
  const [clash] = await tx
    .insert(schema.paymentRefundClashes)
    .values({
      paymentId: payment.id,
      e2eId: pix.e2eId,
      bankRefundId: refund.id,
      amountCents: refund.amountCents,
      liveRefundsCents: live,
      detectedAt: now,
    })
    .returning({ id: schema.paymentRefundClashes.id });
  audit.record({
    section: "finance",
    action: "refund_reported",
    entityType: "payment",
    entityId: payment.id,
    summaryRu: `Банк вернул ${formatMoney(refund.amountCents)} по Pix на ${formatMoney(payment.amountCents)} ${
      label ? `заказа ${label}` : "без заказа"
    }, а возвраты по этому платежу уже ${formatMoney(live)}${
      paymentStatus === "confirmed" ? "" : ` (платёж ${paymentStatus})`
    }: возврат банка не записан, ждёт проверки владельца`,
    diff: {
      after: {
        clash: true,
        clashId: clash.id,
        e2eId: pix.e2eId,
        orderId: payment.orderId,
        amountCents: refund.amountCents,
        liveRefundsCents: live,
        paymentCents: payment.amountCents,
        paymentStatus,
      },
    },
  });
  try {
    await tx.transaction(async (sp) => {
      const texts = {
        amountCents: refund.amountCents,
        paidCents: payment.amountCents,
        liveCents: live,
        orderNumber: label,
      };
      await queueNotification(
        sp,
        {
          event: "pixAttention",
          entityType: "payment",
          entityId: `${payment.id}:clash:${createHash("sha256").update(refund.id, "utf8").digest("hex").slice(0, 12)}`,
          texts: { ru: clashText(texts, "ru"), "pt-BR": clashText(texts, "pt-BR") },
        },
        now,
        { inTransaction: true },
      );
    });
  } catch (error) {
    console.error("[pix] refund clash alert not queued:", (error as Error).name);
  }
}

/** The order's state from its received money: an advance stays scheduled, else what is owed. */
function stateOf(status: TakesMoney, receivedCents: number, finalCents: number): TakesMoney {
  if (status === "job_scheduled") return "job_scheduled";
  if (receivedCents >= finalCents) return "paid";
  return receivedCents > 0 ? "partially_paid" : "awaiting_payment";
}

export interface OrderAfterBankRefunds {
  orderStatus: string;
  receivedCents: number;
  unpaid: UnpaidOrder | null;
}

/**
 * After `bookBankRefunds` on a Pix the panel already knew: the order's state
 * from its received money, as for an undecided refund (see the header). The
 * order row is the caller's, locked `FOR UPDATE`; it carries the owner's mark.
 */
export async function applyBankRefunds(
  tx: DbExecutor,
  audit: AuditRecorder,
  order: OrderForRefunds & { paidAt: Date | null; paidOverrideBy: string | null },
  paymentId: string,
  booked: BookedBankRefund[],
  now: Date,
): Promise<OrderAfterBankRefunds> {
  const money = await receivedOf(tx, order.id);
  const status = order.status;
  const unchanged = { orderStatus: status, receivedCents: money.receivedCents, unpaid: null };
  if (booked.length === 0 || order.finalAmountCents === null) return unchanged;
  if (!(TAKES_MONEY as readonly string[]).includes(status)) return unchanged;
  const label = orderNumber(order.number);
  const cents = booked.reduce((sum, b) => sum + b.amountCents, 0);
  const whyRu = `банк вернул клиенту ${formatMoney(cents)} по Pix`;
  // The owner's «оплачено вручную» mark keeps the order paid; what to do is the owner's decision.
  if (status === "paid" && order.paidOverrideBy) {
    audit.record({
      section: "orders",
      action: "update",
      entityType: "order",
      entityId: order.id,
      summaryRu: `Заказ ${label} отмечен оплаченным вручную и остаётся оплаченным: ${whyRu}, получено ${formatMoney(money.receivedCents)} из ${formatMoney(order.finalAmountCents)}. Решение по заказу ждёт владельца`,
      diff: {
        after: { status, receivedCents: money.receivedCents, refundIds: booked.map((b) => b.refundId) },
      },
    });
    return unchanged;
  }
  const next = stateOf(status as TakesMoney, money.receivedCents, order.finalAmountCents);
  if (next === status) return unchanged;
  await tx
    .update(schema.orders)
    .set({ status: next, paidAt: next === "paid" ? order.paidAt : null, updatedAt: now })
    .where(eq(schema.orders.id, order.id));
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu: `Заказ ${label}: ${STATUS_RU[status as TakesMoney]} → ${STATUS_RU[next]}, получено ${formatMoney(money.receivedCents)} из ${formatMoney(order.finalAmountCents)} (${whyRu}; решение по заказу ждёт владельца)`,
    diff: {
      before: { status, paidAt: order.paidAt?.toISOString() ?? null },
      after: {
        status: next,
        paidAt: null,
        receivedCents: money.receivedCents,
        finalAmountCents: order.finalAmountCents,
        refundIds: booked.map((b) => b.refundId),
      },
    },
  });
  const unpaid =
    status === "paid"
      ? await unpayOrder(tx, audit, order, paymentId, whyRu, now, booked.at(-1)!.refundId)
      : null;
  return { orderStatus: next, receivedCents: money.receivedCents, unpaid };
}
