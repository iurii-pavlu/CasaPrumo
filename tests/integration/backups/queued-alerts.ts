import { and, asc, eq, isNull } from "drizzle-orm";
import { notificationOutbox, telegramRecipients, users } from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit";

/**
 * The backup alerts queued in this transaction (B-32b: they go through `notification_outbox`),
 * as the messages the owner's linked chats would get: one per row whose person has a chat, in
 * the order they were queued, in the person's language as the dispatch job sends it.
 */
export async function queuedAlerts(tx: DbExecutor): Promise<{ chatId: number; text: string }[]> {
  await setRowScope(tx, systemScope);
  const rows = await tx
    .select({ chatId: telegramRecipients.chatId, texts: notificationOutbox.texts, locale: users.locale })
    .from(notificationOutbox)
    .innerJoin(
      telegramRecipients,
      and(eq(telegramRecipients.userId, notificationOutbox.userId), isNull(telegramRecipients.unlinkedAt)),
    )
    .innerJoin(users, eq(users.id, notificationOutbox.userId))
    .where(eq(notificationOutbox.eventType, "backupFailed"))
    .orderBy(asc(notificationOutbox.createdAt));
  return rows.map((r) => ({ chatId: Number(r.chatId), text: (r.texts as Record<string, string>)[r.locale] }));
}
