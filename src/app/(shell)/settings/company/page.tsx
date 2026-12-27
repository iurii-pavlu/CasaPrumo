import { PriceListProvider } from "@/features/quote/price-list-context";
import { CompanySettingsProvider } from "@/features/settings/company-settings-context";
import { CompanyTab } from "@/features/settings/company-tab";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Settings → «Компания» (S-24, A-28a): target ticket, quote modifiers, travel, legal data. */
export default async function SettingsCompanyPage() {
  await guardPage({ module: "settings" });
  const repos = await repositories();
  return (
    <CompanySettingsProvider value={await repos.settings.company()}>
      <PriceListProvider value={await repos.settings.priceList()}>
        <CompanyTab
          reviewRules={await repos.settings.reviewRules()}
          legal={await repos.settings.legal()}
          fuel={await repos.settings.fuel()}
          calendar={await repos.settings.workCalendar()}
          measurements={await repos.settings.measurementTemplates()}
        />
      </PriceListProvider>
    </CompanySettingsProvider>
  );
}
