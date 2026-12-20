/**
 * Telegram message to the owner when a Pix is booked (B-24b, BACKEND §4.4:
 * "… → audit → Telegram"). Until the notification rules and send queue of
 * B-32 exist it goes straight to the owner's linked chats through the B-30
 * client, like the new-device alert; with no bot token that client is the
 * stand-in, which only logs. TODO(B-32): emit it as a `notification_outbox`
 * event instead.
 *
 * Sent after the webhook has answered and never fails it. Repeats are not
 * announced. No payer name: the masked one stays in the app.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { telegramRecipients, users } from "@/db/schema";
import { formatMoney } from "@/lib/format";
import type { DbExecutor } from "@/server/audit/types";
import type { BotLocale, TelegramClient } from "@/server/telegram";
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

/** Sends one message per new Pix to every active owner's linked chat. Never throws; returns how many went. */
export async function notifyPixReceived(
  db: DbExecutor,
  client: TelegramClient,
  items: BookedPix[],
): Promise<number> {
  if (!items.some((i) => i.outcome.kind !== "duplicate")) return 0;
  let sent = 0;
  try {
    const chats = await db
      .select({ chatId: telegramRecipients.chatId, locale: users.locale })
      .from(telegramRecipients)
      .innerJoin(users, eq(users.id, telegramRecipients.userId))
      .where(and(isNull(telegramRecipients.unlinkedAt), eq(users.role, "owner"), eq(users.status, "active")))
      .orderBy(asc(telegramRecipients.linkedAt));
    for (const chat of chats)
      for (const item of items) {
        const text = pixReceivedText(item, chat.locale);
        if (!text) continue;
        try {
          await client.sendMessage({ chatId: chat.chatId, text });
          sent += 1;
        } catch (error) {
          console.error("[pix] owner message not delivered:", (error as Error).name);
        }
      }
  } catch (error) {
    console.error("[pix] owner message failed:", (error as Error).name);
  }
  return sent;
}
