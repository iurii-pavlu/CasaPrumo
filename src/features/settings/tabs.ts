/** Settings tabs in mockup order (docs/03_screens.md S-24); each tab has its own URL. */
export const settingsTabs = [
  "company",
  "users",
  "ai",
  "integrations",
  "marketing",
  "server",
  "backups",
  "archive",
] as const;
export type SettingsTab = (typeof settingsTabs)[number];

export function isSettingsTab(value: string): value is SettingsTab {
  return (settingsTabs as readonly string[]).includes(value);
}
