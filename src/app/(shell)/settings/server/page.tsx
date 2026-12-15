import { ServerTab } from "@/features/settings/server-tab";
import { guardPage } from "@/server/access";

/** Settings → «Сервер и обновления» (S-24, mockup Server, docs/BACKEND.md §18–19). */
export default async function SettingsServerPage() {
  await guardPage({ module: "settings" });
  return <ServerTab />;
}
