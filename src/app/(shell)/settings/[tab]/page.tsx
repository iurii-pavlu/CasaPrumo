import { notFound } from "next/navigation";
import { IntegrationsTab } from "@/features/settings/integrations-tab";
import { SettingsTabPlaceholder } from "@/features/settings/settings-tab-placeholder";
import { isSettingsTab } from "@/features/settings/tabs";
import { loadUsers } from "@/features/settings/users-load";
import { UsersTab } from "@/features/settings/users-tab";
import { guardPage } from "@/server/access";

/**
 * Tabs this route renders: «Пользователи и права» and «Интеграции» (A-28b).
 * The others have their own `settings/<tab>/page.tsx`, which takes precedence.
 * A tab added to `settingsTabs` without a screen shows the placeholder.
 */
export function generateStaticParams() {
  return [{ tab: "users" }, { tab: "integrations" }];
}

export default async function SettingsTabPage({ params }: PageProps<"/settings/[tab]">) {
  const viewer = await guardPage({ module: "settings" });
  const { tab } = await params;
  if (!isSettingsTab(tab)) notFound();
  if (tab === "users") {
    // B-12: the real `users` table for the signed-in owner; null in the demo.
    const data = await loadUsers(viewer);
    return <UsersTab real={data && viewer ? { ...data, viewerId: viewer.personId } : null} />;
  }
  if (tab === "integrations") return <IntegrationsTab />;
  return <SettingsTabPlaceholder tab={tab} />;
}
