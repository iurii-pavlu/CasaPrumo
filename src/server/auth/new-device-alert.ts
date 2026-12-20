/**
 * Telegram message to the owner when someone completes a sign-in from a new
 * browser (B-09b, docs/03_screens.md S-29 «Новое устройство»). Since B-32b it
 * is queued as the `newDeviceLogin` event (`notification_outbox`) and the
 * `notification_dispatch` job sends it by its rule (on and urgent by default:
 * a security alert does not wait out the quiet hours).
 *
 * Queued after the sign-in has committed and never blocks or fails it.
 */
import type { DbExecutor } from "../audit";
import { JOBS_TIME_ZONE } from "../jobs/types";
import { queueNotification } from "../notifications/outbox";
import type { BotLocale } from "../telegram";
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

/**
 * Queues the message for every active owner. Each sign-in is its own entity,
 * so two new browsers within 10 minutes are both told. Never throws; returns
 * how many messages were queued (0 when the owner switched the event off).
 */
export async function notifyNewDevice(db: DbExecutor, event: NewDeviceSignIn): Promise<number> {
  try {
    const result = await queueNotification(
      db,
      {
        event: "newDeviceLogin",
        entityType: "user",
        entityId: `${event.userId}:${event.at.toISOString()}`,
        texts: { ru: newDeviceText(event, "ru"), "pt-BR": newDeviceText(event, "pt-BR") },
      },
      event.at,
    );
    return result.queued;
  } catch (error) {
    console.error("[auth] new-device message not queued:", (error as Error).name);
    return 0;
  }
}
