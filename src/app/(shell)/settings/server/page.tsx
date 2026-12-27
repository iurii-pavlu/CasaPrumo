import { ServerTab } from "@/features/settings/server-tab";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Settings → «Сервер и обновления» (S-24, mockup Server, docs/BACKEND.md §18–19). */
export default async function SettingsServerPage() {
  await guardPage({ module: "settings" });
  // B-44b: the server's recorded health with the database; null in the demo.
  // B-43b-2: and the updater agent's state, the history and the newest command.
  const settings = (await repositories()).settings;
  const [live, updates] = await Promise.all([settings.serverHealth(), settings.serverUpdates()]);
  return <ServerTab live={live} updates={updates} />;
}
