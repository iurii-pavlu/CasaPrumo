import { SettingsTabs } from "@/features/settings/settings-tabs";

/** Settings (S-24), opened from the gear in the top bar: tabs over every settings page. */
export default function SettingsLayout({ children }: LayoutProps<"/settings">) {
  return (
    <>
      <SettingsTabs />
      {children}
    </>
  );
}
