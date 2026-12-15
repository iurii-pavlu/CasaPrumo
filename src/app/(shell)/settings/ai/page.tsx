import { AiNotificationsTab } from "@/features/settings/ai-notifications-tab";
import { guardPage } from "@/server/access";

/** Settings → «ИИ и уведомления» (S-24, mockup Settings). */
export default async function SettingsAiPage() {
  await guardPage({ module: "settings" });
  return <AiNotificationsTab />;
}
