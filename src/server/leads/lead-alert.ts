/**
 * Telegram message to the owner about a new lead (BACKEND §4.1 "… → audit →
 * Telegram 'new lead'"; B-31b). Queued as the `newLead` event after the
 * lead's transaction has committed; the `notification_dispatch` job sends it
 * by the rule (instant by default, waits out the quiet hours). Never names the
 * client or the phone: the order number, the city and where the lead came
 * from, so the owner opens the order in the panel. Never fails the intake.
 */
import { leadSources } from "@/demo/leads";
import type { DbExecutor } from "@/server/audit/types";
import { queueNotification } from "@/server/notifications/outbox";
import type { BotLocale } from "@/server/telegram";
import type { SavedLead } from "./intake";

export type NewLeadInfo = Pick<
  SavedLead,
  "orderNumber" | "cityName" | "source" | "campaignCode" | "isNewClient"
>;

/** The message in one language. Plain text (B-30). */
export function newLeadText(lead: NewLeadInfo, locale: BotLocale): string {
  const ru = locale === "ru";
  const source = `${leadSources[lead.source][locale]}${lead.campaignCode ? ` (${lead.campaignCode})` : ""}`;
  return ru
    ? `Casa Prumo: новая заявка, заказ ${lead.orderNumber}. ${lead.cityName}, ${source}, ${lead.isNewClient ? "новый клиент" : "клиент уже был в базе"}. Откройте заказ в «Заказах».`
    : `Casa Prumo: novo lead, pedido ${lead.orderNumber}. ${lead.cityName}, ${source}, ${lead.isNewClient ? "cliente novo" : "cliente já cadastrado"}. Abra o pedido em «Pedidos».`;
}

/** Queues `newLead` for the owner (by the rule). Never throws; returns the rows queued. */
export async function queueNewLeadNotification(
  db: DbExecutor,
  lead: NewLeadInfo & Pick<SavedLead, "orderId">,
  now: Date = new Date(),
): Promise<number> {
  try {
    const result = await queueNotification(
      db,
      {
        event: "newLead",
        entityType: "order",
        entityId: lead.orderId,
        texts: { ru: newLeadText(lead, "ru"), "pt-BR": newLeadText(lead, "pt-BR") },
      },
      now,
    );
    return result.queued;
  } catch (error) {
    console.error("[leads] new-lead message not queued:", (error as Error).name);
    return 0;
  }
}
