import { CompanySettingsProvider } from "@/features/settings/company-settings-context";
import { CompanyTab } from "@/features/settings/company-tab";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Settings → «Компания» (S-24, A-28a): target ticket, quote modifiers, travel, company facts. */
export default async function SettingsCompanyPage() {
  await guardPage({ module: "settings" });
  const company = await (await repositories()).settings.company();
  return (
    <CompanySettingsProvider value={company}>
      <CompanyTab />
    </CompanySettingsProvider>
  );
}
