import { notFound } from "next/navigation";
import { SettingsTabPlaceholder } from "@/features/settings/settings-tab-placeholder";
import { isSettingsTab, settingsTabs } from "@/features/settings/tabs";

/** Tabs with their own `settings/<tab>/page.tsx`, which takes precedence over this route. */
const builtTabs: readonly string[] = ["ai", "company"];

/**
 * Tabs without a screen yet (Пользователи и права, Интеграции: A-28b;
 * Сервер и обновления, Резервные копии: A-27). A built tab adds its own page
 * and joins `builtTabs`.
 */
export function generateStaticParams() {
  return settingsTabs.filter((tab) => !builtTabs.includes(tab)).map((tab) => ({ tab }));
}

export default async function SettingsTabPage({ params }: PageProps<"/settings/[tab]">) {
  const { tab } = await params;
  if (!isSettingsTab(tab)) notFound();
  return <SettingsTabPlaceholder tab={tab} />;
}
