import { SettingsTabs } from "@/features/settings/settings-tabs";
import { guardPage } from "@/server/access";

/** Settings (S-24), opened from the gear in the top bar: tabs over every settings page. */
export default async function SettingsLayout({ children }: LayoutProps<"/settings">) {
  await guardPage({ module: "settings" });
  return (
    <>
      <SettingsTabs />
      {children}
    </>
  );
}
