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
import { orderInstallers } from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { queueNotification } from "@/server/notifications/outbox";
import type { BotLocale } from "@/server/telegram";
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
  // S1d-4: a Pix on no order that the bank had already given back in full: its inbox row is closed.
  if (outcome.kind === "unmatched" && (outcome.refundsBooked?.cents ?? 0) >= item.pix.amountCents)
    return ru
      ? `Casa Prumo: получен Pix ${amount} без заказа, но банк уже вернул его клиенту целиком. Ничего делать не нужно.`
      : `Casa Prumo: Pix de ${amount} recebido sem pedido, mas o banco já o devolveu inteiro ao cliente. Nada a fazer.`;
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
  // Rule 5 (S1d): the bank had already given the money back, so the order still waits for it.
  if (outcome.orderStatus === "awaiting_payment")
    return ru
      ? `Casa Prumo: получен Pix ${amount}, но банк уже вернул его клиенту; заказ ${outcome.orderNumber} ждёт оплату.`
      : `Casa Prumo: Pix de ${amount} recebido, mas o banco já o devolveu ao cliente; o pedido ${outcome.orderNumber} aguarda pagamento.`;
  const due = formatMoney(outcome.finalAmountCents - outcome.confirmedCents);
  return ru
    ? `Casa Prumo: получен Pix ${amount}, заказ ${outcome.orderNumber} оплачен частично, осталось ${due}.`
    : `Casa Prumo: Pix de ${amount} recebido, pedido ${outcome.orderNumber} pago em parte, faltam ${due}.`;
}

/**
 * Queues one notification per new Pix (B-32a): `pixReceived` for a Pix booked
 * to an order (told to the owner, and to the order's installers when the rule
 * says so), `unmatchedPayment` for one waiting in the inbox (urgent by default:
 * it passes quiet hours). Repeats are not announced; a refund's urgent
 * `pixAttention` is queued by the booking itself (`reportRefunds`, B-47 S2). The dispatch job sends
 * them by the rules. Never throws; returns how many rows were queued.
 */
export async function queuePixNotifications(
  db: DbExecutor,
  items: BookedPix[],
  now: Date = new Date(),
): Promise<number> {
  let queued = 0;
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

const REFUND_STATE: Record<BotLocale, Record<string, string>> = {
  ru: { DEVOLVIDO: "выполнен", EM_PROCESSAMENTO: "в обработке", NAO_REALIZADO: "не выполнен" },
  "pt-BR": { DEVOLVIDO: "devolvido", EM_PROCESSAMENTO: "em processamento", NAO_REALIZADO: "não realizado" },
};
const UNKNOWN_STATE: Record<BotLocale, string> = { ru: "статус неизвестен", "pt-BR": "status desconhecido" };

/** A refund the bank says did not happen (`NAO_REALIZADO`) is not money given back. */
export const countsAsRefunded = (refund: { status: string }) => refund.status !== "NAO_REALIZADO";

/**
 * A refund report on a Pix (B-47 S2): each refund with the state the bank gives
 * (done, in progress, not done, unknown), the payment and its order.
 */
export function pixRefundText(
  report: {
    refunds: readonly { amountCents: number; status: string }[];
    paidCents: number;
    orderNumber: string | null;
  },
  locale: BotLocale,
): string {
  const items = report.refunds
    .map((r) => `${formatMoney(r.amountCents)} (${REFUND_STATE[locale][r.status] ?? UNKNOWN_STATE[locale]})`)
    .join(", ");
  const paid = formatMoney(report.paidCents);
  if (locale === "ru")
    return `Casa Prumo: банк сообщил о возврате по Pix на ${paid}${
      report.orderNumber ? `, заказ ${report.orderNumber}` : ", Pix без заказа"
    }: ${items}. Проверьте эту оплату в банке и в «Финансах».`;
  return `Casa Prumo: o banco informou uma devolução do Pix de ${paid}${
    report.orderNumber ? `, pedido ${report.orderNumber}` : ", Pix sem pedido"
  }: ${items}. Confira este pagamento no banco e em «Finanças».`;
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
