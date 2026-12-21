/**
 * Mailing from PostgreSQL (B-06c): the marketing templates and the send log of
 * the wa.me queue, with the clients and orders the segments pick from (the
 * same rows as Clients, so both screens agree on consent and tags).
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { MailingLogEntry, MailingTemplate } from "@/demo/mailing";
import type { MailingData } from "@/features/mailing/data";
import type { DbExecutor } from "@/server/audit/types";
import { loadLatestBatch } from "@/server/mailing/service";
import { loadOrdersData } from "./orders";
import { localInstant } from "./shared";

type QueueRow = {
  id: string;
  clientId: string;
  code: string | null;
  campaign: string | null;
  openedAt: Date | null;
  sentMarkedAt: Date | null;
};

/**
 * Log lines of one prepared chat: the moment it was opened and the moment it
 * was marked as sent (a chat only prepared has none yet).
 */
export function logEntriesOf(row: QueueRow): MailingLogEntry[] {
  const templateCode = row.code ?? row.campaign ?? "—";
  const entries: MailingLogEntry[] = [];
  if (row.openedAt)
    entries.push({
      id: `${row.id}:opened`,
      at: localInstant(row.openedAt),
      clientId: row.clientId,
      templateCode,
      status: "opened",
    });
  if (row.sentMarkedAt)
    entries.push({
      id: `${row.id}:sent`,
      at: localInstant(row.sentMarkedAt),
      clientId: row.clientId,
      templateCode,
      status: "sent_marked",
    });
  return entries;
}

export async function loadMailingData(db: DbExecutor): Promise<MailingData> {
  const { clients, orders, clientRecords, orderServices } = await loadOrdersData(db);

  const templateRows = await db
    .select()
    .from(schema.messageTemplates)
    .where(
      and(
        eq(schema.messageTemplates.kind, "marketing"),
        eq(schema.messageTemplates.lang, "pt-BR"),
        isNull(schema.messageTemplates.deletedAt),
      ),
    )
    .orderBy(asc(schema.messageTemplates.createdAt), asc(schema.messageTemplates.id));
  const toTemplate = (r: (typeof templateRows)[number]): MailingTemplate => ({
    id: r.id,
    code: r.code,
    name: { ru: r.nameRu, "pt-BR": r.namePt },
    purpose: { ru: r.purposeRu ?? "", "pt-BR": r.purposePt ?? "" },
    body: r.body,
    ...(r.promo !== null && { promo: r.promo }),
  });
  const templates = templateRows.filter((r) => r.active).map(toTemplate);
  const archived = templateRows.filter((r) => !r.active).map(toTemplate);

  const queueRows = await db
    .select({
      id: schema.messageQueue.id,
      clientId: schema.messageQueue.clientId,
      code: schema.messageTemplates.code,
      campaign: schema.messageQueue.campaign,
      openedAt: schema.messageQueue.openedAt,
      sentMarkedAt: schema.messageQueue.sentMarkedAt,
    })
    .from(schema.messageQueue)
    .leftJoin(schema.messageTemplates, eq(schema.messageTemplates.id, schema.messageQueue.templateId))
    .where(eq(schema.messageQueue.kind, "marketing"))
    .orderBy(asc(schema.messageQueue.createdAt), asc(schema.messageQueue.id));

  return {
    clients,
    orders,
    clientRecords,
    orderServices,
    templates,
    archived,
    log: queueRows.flatMap(logEntriesOf),
    onServer: true,
    queue: await loadLatestBatch(db),
  };
}
