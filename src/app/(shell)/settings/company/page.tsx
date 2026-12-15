import { CompanyTab } from "@/features/settings/company-tab";
import { guardPage } from "@/server/access";

/** Settings → «Компания» (S-24, A-28a): target ticket, quote modifiers, travel, company facts. */
export default async function SettingsCompanyPage() {
  await guardPage({ module: "settings" });
  return <CompanyTab />;
}
