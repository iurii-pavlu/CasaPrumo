/**
 * Telegram message when a Pix is booked (B-24b, BACKEND §4.4: "… → audit →
 * Telegram"). Since B-32a it is queued (`notification_outbox`) and the
 * `notification_dispatch` job sends it by the rules: `pixReceived` waits out
 * quiet hours, `unmatchedPayment` is urgent. Queued after the webhook has
 * answered (or after a reconcile run) and never fails it. Repeats are not
 * announced. No payer name: the masked one stays in the app.
 *
 * B-47 S2: what the owner must look at now goes as `pixAttention` (owner only,
 * urgent, cannot be switched off): a refund the bank reports on a Pix (a repeat
 * that carries it, or a first record that already does), and a reconcile run
 * that could not book a Pix, met a record it cannot read, left one for the
 * next run or had its window cut at 7 days. Each is said once, as the journal
 * says it once.
 */
import { eq } from "drizzle-orm";
import { orderInstallers, orders, payments } from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { queueNotification } from "@/server/notifications/outbox";
import { orderNumber } from "@/server/repositories/db/shared";
import type { BotLocale } from "@/server/telegram";
import type { RefundsReported } from "./booking";
import type { ReconcileAlert } from "./reconcile";
import type { BookedPix } from "./webhook-intake";

const reasonText: Record<BotLocale, Record<"no_txid" | "unknown_txid" | "charge_closed", string>> = {
  ru: {
    no_txid: "без ссылки на счёт",
    unknown_txid: "по неизвестному счёту",
    charge_closed: "по уже закрытому счёту",
  },
  "pt-BR": {
    no_txid: "sem cobrança indicada",
    unknown_txid: "para uma cobrança desconhecida",
    charge_closed: "para uma cobrança já encerrada",
  },
};

/** The line for one booked Pix in the owner's language, or null for a repeat. Plain text (B-30). */
export function pixReceivedText(item: BookedPix, locale: BotLocale): string | null {
  const ru = locale === "ru";
  const amount = formatMoney(item.pix.amountCents);
  const { outcome } = item;
  if (outcome.kind === "duplicate") return null;
  if (outcome.kind === "unmatched") {
    const order = outcome.orderNumber
      ? ru
        ? ` заказа ${outcome.orderNumber}`
        : ` do pedido ${outcome.orderNumber}`
      : "";
    return ru
      ? `Casa Prumo: получен Pix ${amount} ${reasonText.ru[outcome.reason]}${order}. Сопоставьте его с заказом в «Финансах».`
      : `Casa Prumo: Pix de ${amount} recebido ${reasonText["pt-BR"][outcome.reason]}${order}. Associe-o a um pedido em «Finanças».`;
  }
  if (outcome.orderStatus === "paid")
    return ru
      ? `Casa Prumo: получен Pix ${amount}, заказ ${outcome.orderNumber} оплачен.`
      : `Casa Prumo: Pix de ${amount} recebido, pedido ${outcome.orderNumber} pago.`;
  const due = formatMoney(outcome.finalAmountCents - outcome.confirmedCents);
  return ru
    ? `Casa Prumo: получен Pix ${amount}, заказ ${outcome.orderNumber} оплачен частично, осталось ${due}.`
    : `Casa Prumo: Pix de ${amount} recebido, pedido ${outcome.orderNumber} pago em parte, faltam ${due}.`;
}

/**
 * Queues one notification per new Pix (B-32a): `pixReceived` for a Pix booked
 * to an order (told to the owner, and to the order's installers when the rule
 * says so), `unmatchedPayment` for one waiting in the inbox (urgent by default:
 * it passes quiet hours), and `pixAttention` for refunds reported for the first
 * time (B-47 S2). Repeats are not announced. The dispatch job sends
 * them by the rules. Never throws; returns how many rows were queued.
 */
export async function queuePixNotifications(
  db: DbExecutor,
  items: BookedPix[],
  now: Date = new Date(),
): Promise<number> {
  let queued = await queueRefundAlerts(db, items, now);
  for (const item of items) {
    const { outcome } = item;
    if (outcome.kind === "duplicate") continue;
    const ru = pixReceivedText(item, "ru");
    const pt = pixReceivedText(item, "pt-BR");
    if (!ru || !pt) continue;
    try {
      queued += await db.transaction(async (tx) => {
        await setRowScope(tx, systemScope);
        const installerIds =
          outcome.kind === "booked"
            ? (
                await tx
                  .select({ id: orderInstallers.userId })
                  .from(orderInstallers)
                  .where(eq(orderInstallers.orderId, outcome.orderId))
              ).map((r) => r.id)
            : [];
        const result = await queueNotification(
          tx,
          {
            event: outcome.kind === "booked" ? "pixReceived" : "unmatchedPayment",
            entityType: "payment",
            entityId: outcome.paymentId,
            texts: { ru, "pt-BR": pt },
            installerIds,
          },
          now,
          { inTransaction: true },
        );
        return result.queued;
      });
    } catch (error) {
      console.error("[pix] owner message not queued:", (error as Error).name);
    }
  }
  return queued;
}

// ── B-47 S2: what the owner must look at now ─────────────────────────────

/** A refund the bank reported on a Pix: how much, of what, on which order (when it has one). */
export function pixRefundText(
  refund: { refundCents: number; paidCents: number; orderNumber: string | null },
  locale: BotLocale,
): string {
  const refunded = formatMoney(refund.refundCents);
  const paid = formatMoney(refund.paidCents);
  if (locale === "ru")
    return `Casa Prumo: банк сообщил о возврате по Pix: ${refunded} из ${paid}${
      refund.orderNumber ? `, заказ ${refund.orderNumber}` : ", Pix без заказа"
    }. Проверьте эту оплату в банке и в «Финансах».`;
  return `Casa Prumo: o banco informou uma devolução de Pix: ${refunded} de ${paid}${
    refund.orderNumber ? `, pedido ${refund.orderNumber}` : ", Pix sem pedido"
  }. Confira este pagamento no banco e em «Finanças».`;
}

const dayText = (day: string, locale: BotLocale) => {
  const [y, m, d] = day.split("-");
  return locale === "ru" ? `${d}.${m}.${y}` : `${d}/${m}/${y}`;
};

/** A reconcile run the owner must look at: what it left out and whether its window was cut. */
export function reconcileAlertText(alert: ReconcileAlert, locale: BotLocale): string {
  const ru = locale === "ru";
  const parts = [
    alert.notBookable > 0
      ? ru
        ? `не удалось записать Pix: ${alert.notBookable}`
        : `Pix não registrados: ${alert.notBookable}`
      : null,
    alert.unreadable > 0
      ? ru
        ? `записи банка, которые не прочитать: ${alert.unreadable}`
        : `registros do banco ilegíveis: ${alert.unreadable}`
      : null,
    alert.retry > 0
      ? ru
        ? `Pix ждут следующей сверки (настройки выплат): ${alert.retry}`
        : `Pix aguardando a próxima conciliação (configuração de repasses): ${alert.retry}`
      : null,
    alert.cappedBefore
      ? ru
        ? `сверка не шла больше 7 дней, Pix до ${dayText(alert.cappedBefore, locale)} сверьте в банке`
        : `a conciliação ficou parada mais de 7 dias, confira no banco os Pix antes de ${dayText(alert.cappedBefore, locale)}`
      : null,
  ].filter(Boolean);
  return ru
    ? `Casa Prumo: сверка Pix с банком требует проверки: ${parts.join("; ")}. Подробности в журнале действий.`
    : `Casa Prumo: a conciliação de Pix com o banco precisa de atenção: ${parts.join("; ")}. Detalhes no histórico de ações.`;
}

/** The refunds this booking reported for the first time, if any. */
function refundsOf(item: BookedPix): RefundsReported | null {
  const { outcome } = item;
  const refunds =
    outcome.kind === "duplicate"
      ? { count: outcome.refundsReported, cents: outcome.refundCentsReported }
      : outcome.refunds;
  return refunds && refunds.count > 0 ? refunds : null;
}

/**
 * Queues one urgent `pixAttention` per Pix whose refunds the bank reported for
 * the first time. Never throws; returns how many rows were queued.
 */
export async function queueRefundAlerts(
  db: DbExecutor,
  items: BookedPix[],
  now: Date = new Date(),
): Promise<number> {
  let queued = 0;
  for (const item of items) {
    const refunds = refundsOf(item);
    if (!refunds) continue;
    const { outcome } = item;
    try {
      queued += await db.transaction(async (tx) => {
        await setRowScope(tx, systemScope);
        let label: string | null = outcome.kind === "duplicate" ? null : outcome.orderNumber;
        if (outcome.kind === "duplicate") {
          const [row] = await tx
            .select({ number: orders.number })
            .from(payments)
            .innerJoin(orders, eq(orders.id, payments.orderId))
            .where(eq(payments.id, outcome.paymentId));
          label = row ? orderNumber(row.number) : null;
        }
        const refund = { refundCents: refunds.cents, paidCents: item.pix.amountCents, orderNumber: label };
        const result = await queueNotification(
          tx,
          {
            event: "pixAttention",
            entityType: "payment",
            entityId: outcome.paymentId,
            texts: { ru: pixRefundText(refund, "ru"), "pt-BR": pixRefundText(refund, "pt-BR") },
          },
          now,
          { inTransaction: true },
        );
        return result.queued;
      });
    } catch (error) {
      console.error("[pix] refund alert not queued:", (error as Error).name);
    }
  }
  return queued;
}

/** Queues the urgent `pixAttention` of a reconcile run (one per run). Never throws. */
export async function queueReconcileAlert(
  db: DbExecutor,
  alert: ReconcileAlert,
  runId: string,
  now: Date = new Date(),
): Promise<number> {
  try {
    const result = await queueNotification(
      db,
      {
        event: "pixAttention",
        entityType: "pix_reconcile",
        entityId: runId,
        texts: { ru: reconcileAlertText(alert, "ru"), "pt-BR": reconcileAlertText(alert, "pt-BR") },
      },
      now,
    );
    return result.queued;
  } catch (error) {
    console.error("[pix] reconcile alert not queued:", (error as Error).name);
    return 0;
  }
}
