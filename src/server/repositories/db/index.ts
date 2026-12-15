/** The database repositories (B-06a, B-06b, B-06c) over one connection: the app's pool or a test transaction. */
import type { DbExecutor } from "@/server/audit/types";
import { demoMarketingData, demoSocialData } from "../demo";
import type { Repositories } from "../types";
import { loadFinanceData } from "./finance";
import { loadGoalsData } from "./goals";
import { loadJobsData } from "./jobs";
import { loadMailingData } from "./mailing";
import { loadMetricsData } from "./metrics";
import { loadOrdersData } from "./orders";
import { loadPartnersData } from "./partners";
import { loadQuoteSource, quoteIds } from "./quotes";
import { loadReportsData } from "./reports";
import { loadCompanySettings } from "@/server/settings/company";
import { loadTeamData } from "./team";
import { loadPriceList } from "./pricing";

export function dbRepositories(db: DbExecutor): Repositories {
  return {
    source: "db",
    orders: { load: () => loadOrdersData(db) },
    jobs: { load: () => loadJobsData(db) },
    quotes: { ids: () => quoteIds(db), load: (id) => loadQuoteSource(db, id) },
    finance: { load: () => loadFinanceData(db) },
    goals: { load: () => loadGoalsData(db) },
    team: { load: () => loadTeamData(db) },
    partners: { load: () => loadPartnersData(db) },
    mailing: { load: () => loadMailingData(db) },
    metrics: { load: () => loadMetricsData(db) },
    // No tables before Phase C (ads, GA4) and D5 (social): the demo set until then.
    marketing: { load: async () => demoMarketingData },
    social: { load: async () => demoSocialData },
    reports: { load: () => loadReportsData(db) },
    settings: {
      company: () => loadCompanySettings(db, new Date()),
      priceList: () => loadPriceList(db, new Date()),
    },
  };
}
