/**
 * Telegram message to the owner when someone in the Instagram Direct bot asks
 * for a person (docs/BACKEND.md §21, C-09; event `humanRequested`). Queued in
 * the delivery's own transaction, so an ask that is saved is always told.
 * Inside the working hours it is urgent and goes at once; outside them it
 * waits for the end of the quiet hours like any other message. It never names
 * the person: when they asked and the city, so the owner opens Instagram.
 */
import { nextWorkingInstant } from "@/features/orders/follow-up-schedule";
import type { DbExecutor } from "@/server/audit/types";
import { FollowUpError, loadWorkingHours } from "@/server/follow-ups/service";
import { queueNotification } from "@/server/notifications/outbox";
import { localInstant } from "@/server/repositories/db/shared";
import type { BotLocale } from "@/server/telegram";

export interface HumanRequest {
  /** When the person asked. */
  at: Date;
  /** One of our cities, when the bot knows it. */
  cityName: string | null;
}

/** The message in one language. Plain text (B-30). */
export function humanRequestedText({ at, cityName }: HumanRequest, locale: BotLocale): string {
  const s = localInstant(at);
  const when = `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}`;
  const where = cityName ? `, ${cityName}` : "";
  return locale === "ru"
    ? `Casa Prumo: в Instagram Direct клиент просит человека (${when}${where}). Ответьте ему в Instagram.`
    : `Casa Prumo: no Instagram Direct um cliente pede atendimento humano (${when}${where}). Responda no Instagram.`;
}

/** Whether `at` is inside the working hours; a stored setting that does not parse counts as inside. */
async function inWorkingHours(tx: DbExecutor, at: Date): Promise<boolean> {
  try {
    return nextWorkingInstant(at, await loadWorkingHours(tx, at)).getTime() === at.getTime();
  } catch (error) {
    if (error instanceof FollowUpError) return true;
    throw error;
  }
}

/** Queues the alert inside the open transaction `tx`; returns the rows queued. */
export async function queueHumanRequested(
  tx: DbExecutor,
  conversationId: string,
  request: HumanRequest,
  now: Date,
): Promise<number> {
  const { queued } = await queueNotification(
    tx,
    {
      event: "humanRequested",
      entityType: "bot_conversation",
      entityId: conversationId,
      texts: { ru: humanRequestedText(request, "ru"), "pt-BR": humanRequestedText(request, "pt-BR") },
      urgent: await inWorkingHours(tx, now),
    },
    now,
    { inTransaction: true },
  );
  return queued;
}
