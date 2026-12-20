/**
 * The data of «Уведомления в Telegram» (Settings → «ИИ и уведомления», B-32b):
 * the screen's rules and the quiet hours, read with the viewer's row scope
 * (row security: owner and system only, so another role sees the defaults).
 */
import type { NotificationRule } from "@/demo/settings";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import type { Role } from "@/demo/types";
import { loadNotificationSettings, type QuietHours } from "@/server/notifications/settings";

export interface NotificationScreen {
  rules: NotificationRule[];
  quiet: QuietHours;
}

export async function loadNotificationScreen(
  db: DbExecutor,
  viewer: { role: Role; personId: string },
  at: Date = new Date(),
): Promise<NotificationScreen> {
  const settings = await withRowScope(db, rowScopeOf(viewer), (tx) => loadNotificationSettings(tx, at));
  return { rules: settings.rules as NotificationRule[], quiet: settings.quiet };
}
