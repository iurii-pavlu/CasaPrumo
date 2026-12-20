/**
 * Telegram message when a Pix is booked (B-24b, BACKEND §4.4: "… → audit →
 * Telegram"). Since B-32a it is queued (`notification_outbox`) and the
 * `notification_dispatch` job sends it by the rules: `pixReceived` waits out
 * quiet hours, `unmatchedPayment` is urgent. Queued after the webhook has
 * answered (or after a reconcile run) and never fails it. Repeats are not
 * announced. No payer name: the masked one stays in the app.
 */
import { eq } from "drizzle-orm";
import { orderInstallers } from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { queueNotification } from "@/server/notifications/outbox";
import type { BotLocale } from "@/server/telegram";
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
 * it passes quiet hours). Repeats are not announced. The dispatch job sends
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
