/**
 * Telegram message to the owner when someone completes a sign-in from a new
 * browser (B-09b, docs/03_screens.md S-29 «Новое устройство»). Until the
 * notification rules and send queue of B-32 exist it goes straight to the
 * owner's linked chats through the B-30 client, like the backup alerts; with
 * no bot token that client is the stand-in, which only logs.
 * TODO(B-32): emit it as a `notification_outbox` event instead.
 *
 * Sent after the sign-in has committed and never blocks or fails it.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { telegramRecipients, users } from "@/db/schema";
import type { DbExecutor } from "../audit";
import { JOBS_TIME_ZONE } from "../jobs/types";
import type { BotLocale, TelegramClient } from "../telegram";
import type { NewDeviceSignIn } from "./two-factor";

const roleNames: Record<BotLocale, Record<NewDeviceSignIn["role"], string>> = {
  ru: {
    owner: "владелец",
    manager: "менеджер",
    installer: "монтажник",
    accountant: "бухгалтер",
    contractor: "подрядчик",
  },
  "pt-BR": {
    owner: "proprietário",
    manager: "gerente",
    installer: "instalador",
    accountant: "contador",
    contractor: "prestador",
  },
};

/** The message in the owner's language. Plain text (B-30: no parse mode). */
export function newDeviceText(event: NewDeviceSignIn, locale: BotLocale): string {
  const ru = locale === "ru";
  const at = new Intl.DateTimeFormat(ru ? "ru-RU" : "pt-BR", {
    timeZone: JOBS_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(event.at);
  const device = event.label || (ru ? "браузер не распознан" : "navegador não reconhecido");
  const role = roleNames[locale][event.role] ?? event.role;
  const ip = event.ip ? `, IP ${event.ip}` : "";
  return ru
    ? `Casa Prumo: вход с нового устройства. ${event.name} (${role}), ${at}: ${device}${ip}. Если это не он, сбросьте ему 2FA в «Настройки → Пользователи и права» и попросите сменить пароль.`
    : `Casa Prumo: login de um novo dispositivo. ${event.name} (${role}), ${at}: ${device}${ip}. Se não foi essa pessoa, redefina o 2FA dela em «Configurações → Usuários e permissões» e peça para trocar a senha.`;
}

/** Sends the message to every active owner's linked chat. Never throws; returns how many got it. */
export async function notifyNewDevice(
  db: DbExecutor,
  client: TelegramClient,
  event: NewDeviceSignIn,
): Promise<number> {
  let sent = 0;
  try {
    const chats = await db
      .select({ chatId: telegramRecipients.chatId, locale: users.locale })
      .from(telegramRecipients)
      .innerJoin(users, eq(users.id, telegramRecipients.userId))
      .where(and(isNull(telegramRecipients.unlinkedAt), eq(users.role, "owner"), eq(users.status, "active")))
      .orderBy(asc(telegramRecipients.linkedAt));
    for (const chat of chats) {
      try {
        await client.sendMessage({ chatId: chat.chatId, text: newDeviceText(event, chat.locale) });
        sent += 1;
      } catch (error) {
        console.error("[auth] new-device message not delivered:", (error as Error).name);
      }
    }
  } catch (error) {
    console.error("[auth] new-device message failed:", (error as Error).name);
  }
  return sent;
}
