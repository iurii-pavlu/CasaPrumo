import { AiNotificationsTab } from "@/features/settings/ai-notifications-tab";
import { guardPage } from "@/server/access";
import { appDb, dataSource } from "@/server/repositories";
import {
  loadNotificationScreen,
  loadTelegramCard,
  telegramSource,
  type NotificationScreen,
  type TelegramCardData,
} from "@/server/settings";

/** Settings → «ИИ и уведомления» (S-24, mockup Settings). */
export default async function SettingsAiPage() {
  const viewer = await guardPage({ module: "settings" });
  // With the database the Telegram card is the owner's real bot (B-06c) and the
  // notification rules are the stored ones (B-32b); AI connections stay on the demo until Phase E.
  let telegram: TelegramCardData | null = null;
  let notifications: NotificationScreen | null = null;
  if (dataSource() === "db" && viewer) {
    const db = await appDb();
    telegram = await loadTelegramCard(db, viewer.personId, await telegramSource(db));
    notifications = await loadNotificationScreen(db, viewer);
  }
  return <AiNotificationsTab telegram={telegram} notifications={notifications} />;
}
