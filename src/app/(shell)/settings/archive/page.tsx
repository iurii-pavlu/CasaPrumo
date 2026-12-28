import { ClientArchivesTab } from "@/features/client-archives/client-archives-tab";
import { guardPage } from "@/server/access";
import { listArchives } from "@/server/clients/archive";
import { appDb, dataSource } from "@/server/repositories";

/** Settings → «Архив клиентов» (C-30c, LGPD; docs/LGPD.md «Archive»): owner only. The demo has none. */
export default async function SettingsArchivePage() {
  const viewer = await guardPage({ module: "settings" });
  const archives =
    dataSource() === "db" && viewer
      ? await (await appDb()).transaction((tx) => listArchives(tx, viewer.personId))
      : [];
  return <ClientArchivesTab archives={archives} />;
}
