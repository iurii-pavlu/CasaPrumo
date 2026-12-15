import { BackupsTab } from "@/features/settings/backups-tab";
import { guardPage } from "@/server/access";

/** Settings → «Резервные копии» (S-24, docs/BACKEND.md §9). */
export default async function SettingsBackupsPage() {
  await guardPage({ module: "settings" });
  return <BackupsTab />;
}
