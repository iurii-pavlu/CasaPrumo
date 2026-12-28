/**
 * The database repositories (B-06a, B-06b, B-06c) over one connection: the
 * app's pool or a test transaction. Every load runs in its own transaction
 * limited to the reader's rows (B-11, `withRowScope`): the repository refuses
 * a section the role never reads, filters the query, and PostgreSQL's
 * row-level security (migration 0013) checks the same rule again.
 */
import { canSeeFirstSteps } from "@/lib/permissions";
import { canBuildReport, reportDetail } from "@/features/reports/report-access";
import { loadFuelSettingsData } from "@/server/settings/fuel";
import { AccessDenied } from "@/server/access/errors";
import { assertSection, withRowScope, type RowScope, type RowSection } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { demoMarketingData, demoSocialData } from "../demo";
import type { Repositories } from "../types";
import { loadFinanceData } from "./finance";
import { loadOrdersKpi } from "./orders-kpi";
import { loadFirstSteps } from "./first-steps";
import { loadFridayReview } from "./friday-review";
import { loadServerHealth } from "./server-health";
import { loadServerUpdates } from "./server-updates";
import { loadGoalsData } from "./goals";
import { loadJobsData } from "./jobs";
import { loadMailingData } from "./mailing";
import { loadMetricsData } from "./metrics";
import { loadCampaigns } from "@/server/marketing/campaigns";
import { loadOrdersData } from "./orders";
import { loadPartnersData } from "./partners";
import { loadQuoteSource, quoteIds } from "./quotes";
import { loadJournal } from "./journal";
import { loadReportCalendar, loadReportSources } from "./reports";
import { loadCompanySettings } from "@/server/settings/company";
import { loadCompanyLegal } from "@/server/settings/legal";
import { loadWorkCalendarData } from "@/server/settings/work-calendar";
import { loadMeasurementTemplates } from "@/server/settings/measurement-templates";
import { loadReviewRules } from "@/server/reviews/service";
import { scopeSocialData } from "./social";
import { loadTeamData } from "./team";
import { loadPriceList } from "./pricing";
import { loadPortfolio } from "@/server/portfolio/load";

export function dbRepositories(db: DbExecutor, scope: RowScope): Repositories {
  /** Checks the section, then reads it in a transaction that names the reader. */
  const read = <T>(section: RowSection, load: (tx: DbExecutor) => Promise<T>): Promise<T> => {
    try {
      assertSection(scope, section);
    } catch (error) {
      return Promise.reject(error);
    }
    return withRowScope(db, scope, load);
  };
  return {
    source: "db",
    orders: {
      // Payment totals of the order card are the owner's alone (B-27c-b, «Оплата получена»).
      load: () =>
        read("orders", (tx) =>
          loadOrdersData(tx, {
            payments: scope.role === "owner",
            // «Клиент согласился» and its changes are the owner's and a manager's (B1b).
            agreements: scope.role === "owner" || scope.role === "manager",
            // So are the clients' answers about job photos (C-03).
            photoConsents: scope.role === "owner" || scope.role === "manager",
          }),
        ),
      kpi: () => read("orders", (tx) => loadOrdersKpi(tx)),
    },
    jobs: { load: () => read("jobs", (tx) => loadJobsData(tx, scope)) },
    quotes: {
      ids: () => read("quotes", (tx) => quoteIds(tx)),
      // The margin is owner-only (BACKEND §4.5): only the owner's quote screen carries what it is
      // made of, and only when the page asks for it (never the client PDF preview).
      load: (id, options) =>
        read("quotes", (tx) =>
          loadQuoteSource(tx, id, { withMargin: options?.margin === true && scope.role === "owner" }),
        ),
    },
    // What each order still owes, for matching a Pix from the inbox, is the owner's alone (B-25c).
    finance: {
      load: () =>
        read("finance", (tx) => loadFinanceData(tx, new Date(), { payments: scope.role === "owner" })),
    },
    goals: {
      load: () => read("goals", (tx) => loadGoalsData(tx, scope)),
      // The review is the owner's page (the route checks it); the row scope still names the reader.
      review: () => read("goals", (tx) => loadFridayReview(tx)),
      // The whole plan, future sprints included: the owner and a manager, whatever the role matrix
      // opens (as the page, `canSeeFirstSteps`). Goals shows the others the current sprint.
      steps: () =>
        scope.role === "system" || canSeeFirstSteps(scope.role)
          ? read("goals", (tx) => loadFirstSteps(tx))
          : Promise.reject(new AccessDenied(403)),
    },
    team: { load: () => read("team", (tx) => loadTeamData(tx)) },
    // The partners' commission rates are the owner's alone (B-42).
    partners: {
      load: () =>
        read("partners", (tx) => loadPartnersData(tx, new Date(), { rates: scope.role === "owner" })),
    },
    mailing: { load: () => read("mailing", (tx) => loadMailingData(tx)) },
    // The average margin is the owner's alone, as an order's margin (BACKEND §4.5).
    metrics: {
      load: () =>
        read("metrics", (tx) => loadMetricsData(tx, new Date(), { margin: scope.role === "owner" })),
    },
    // The campaigns and their spend are real (C-01, C-04); channels, events and the site keep the
    // demo set until C-12 and C-24.
    marketing: {
      load: () =>
        read("marketing", async (tx) => ({
          ...demoMarketingData,
          ...(await loadCampaigns(tx, new Date())),
          onServer: true,
        })),
    },
    // After-photos of orders whose client agreed (C-03): the owner's and a manager's alone.
    portfolio: {
      load: () =>
        scope.role === "owner" || scope.role === "manager"
          ? read("portfolio", (tx) => loadPortfolio(tx))
          : Promise.reject(new AccessDenied(403)),
    },
    // No tables before D5: the demo set until then, cut to the reader's own posts for a contractor.
    social: { load: () => read("social", async () => scopeSocialData(demoSocialData, scope)) },
    reports: {
      calendar: () => read("reports", (tx) => loadReportCalendar(tx, new Date())),
      // Ad figures and the installers' orders only for a reader whose own screens show them (C-18).
      load: (spec) =>
        scope.role === "system" || canBuildReport(scope.role, spec.type)
          ? read("reports", (tx) =>
              loadReportSources(tx, spec, reportDetail(scope.role === "system" ? "owner" : scope.role)),
            )
          : Promise.reject(new AccessDenied(403)),
      // The journal and the backups are the owner's alone (canSeeJournal, BACKEND §8.1).
      journal: (day) =>
        scope.role === "owner"
          ? read("reports", (tx) => loadJournal(tx, day ?? null))
          : Promise.reject(new AccessDenied(403)),
    },
    settings: {
      company: () => read("settings", (tx) => loadCompanySettings(tx, new Date())),
      // The consumables estimate is a cost: the owner's alone, like the margin (B-48b).
      priceList: () =>
        read("settings", (tx) => loadPriceList(tx, new Date(), { costs: scope.role === "owner" })),
      legal: () => read("settings", (tx) => loadCompanyLegal(tx, new Date())),
      reviewRules: () => read("settings", (tx) => loadReviewRules(tx, new Date())),
      serverHealth: () => read("settings", (tx) => loadServerHealth(tx)),
      // Updates are the owner's alone (BACKEND §18); row-level security hides them from anyone else too.
      serverUpdates: () =>
        scope.role === "owner"
          ? read("settings", (tx) => loadServerUpdates(tx))
          : Promise.reject(new AccessDenied(403)),
      fuel: () => read("settings", (tx) => loadFuelSettingsData(tx, new Date())),
      workCalendar: () => read("settings", (tx) => loadWorkCalendarData(tx, new Date())),
      measurementTemplates: () => read("settings", (tx) => loadMeasurementTemplates(tx, new Date())),
    },
  };
}
