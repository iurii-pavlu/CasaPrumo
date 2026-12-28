/**
 * Repository interfaces (B-06a, B-06b, B-06c): what a screen may read, whatever the source.
 * Two implementations: the demo set (`demo.ts`) and PostgreSQL (`db/`).
 */
import type { ContractorPanelData, PanelQuery } from "@/features/contractor/data";
import type { FinanceData } from "@/features/finance/data";
import type { GoalsData } from "@/features/goals/data";
import type { FirstStepsData } from "@/features/goals/first-steps-data";
import type { FridayReviewData } from "@/features/goals/friday-review-data";
import type { ServerHealthLive } from "@/features/settings/server-health-data";
import type { ServerUpdatesLive } from "@/features/settings/server-updates-data";
import type { OrdersKpi } from "@/features/orders/kpi";
import type { JobsData } from "@/features/jobs/data";
import type { MailingData } from "@/features/mailing/data";
import type { MarketingData } from "@/features/marketing/data";
import type { MetricsData } from "@/features/metrics/data";
import type { OrdersData } from "@/features/orders/data";
import type { PartnersData } from "@/features/partners/data";
import type { PortfolioData } from "@/features/portfolio/data";
import type { QuoteSource } from "@/features/quote/data";
import type { PriceList } from "@/features/quote/price-list";
import type { ReportsData } from "@/features/reports/data";
import type { JournalData } from "@/features/reports/journal-data";
import type { CompanySettings } from "@/features/settings/company-logic";
import type { CompanyLegal } from "@/features/settings/legal-logic";
import type { FuelSettingsData } from "@/features/settings/fuel-logic";
import type { WorkCalendarData } from "@/features/settings/work-calendar-logic";
import type { StoredMeasurementTemplates } from "@/lib/measurements";
import type { ReviewRules } from "@/features/reviews/review-request";
import type { SocialData } from "@/features/social/data";
import type { TeamData } from "@/features/team/data";

export type DataSource = "demo" | "db";

export interface OrdersRepository {
  /** Orders, Clients, Cases, Price test and Follow-ups (S-04…S-09). */
  load(): Promise<OrdersData>;
  /** The KPI strip and the screen's clock (B-06c). */
  kpi(): Promise<OrdersKpi>;
}

export interface JobsRepository {
  /** Jobs schedule and job cards (S-11, S-12). */
  load(): Promise<JobsData>;
}

export interface QuotesRepository {
  /** Route ids of the orders a quote can be opened for ("0151"). */
  ids(): Promise<string[]>;
  /**
   * The order, client and saved draft behind `/orders/quote/<id>`; null if no such order.
   * `margin: true` asks for the order's margin context (B-19), which only the owner
   * ever gets; any other page (the client PDF preview included) leaves it out.
   */
  load(id: string, options?: { margin?: boolean }): Promise<QuoteSource | null>;
}

export interface FinanceRepository {
  /** Ledger, payouts, unmatched Pix and the accountant package (S-14). */
  load(): Promise<FinanceData>;
}

export interface GoalsRepository {
  /** The current sprint's objectives and the week's tasks (S-01). */
  load(): Promise<GoalsData>;
  /** The Friday review of this week (S-03): KR changes and the week's tasks; owner's page. */
  review(): Promise<FridayReviewData>;
  /** Every sprint with its objectives and key results («Первые шаги», B-51c); the owner and a manager. */
  steps(): Promise<FirstStepsData>;
}

export interface TeamRepository {
  /** People, person-card fields, pay models and tools held (S-15). */
  load(): Promise<TeamData>;
}

export interface PartnersRepository {
  /** Partners with their clients' orders and the money received (S-19). */
  load(): Promise<PartnersData>;
}

export interface MailingRepository {
  /** Templates, the send log and the clients the segments pick from (S-20). */
  load(): Promise<MailingData>;
}

export interface MetricsRepository {
  /** Funnel, OMTM, channels, alerts and experiments (S-17). */
  load(): Promise<MetricsData>;
}

export interface MarketingRepository {
  /** Channels, campaigns, site and social week, events feed (S-16). */
  load(): Promise<MarketingData>;
}

export interface PortfolioRepository {
  /** Finished works whose client agreed to show the photos (S-16, C-03): owner and manager. */
  load(): Promise<PortfolioData>;
}

export interface ContractorRepository {
  /**
   * One contractor's panel (S-25, C-15): own campaigns as sums, own tasks. A contractor's own, or any
   * contractor's for the owner; everyone else is refused. Null in the demo: the screen reads the demo set.
   */
  load(query: PanelQuery): Promise<ContractorPanelData | null>;
}

export interface SocialRepository {
  /** Posts, media, accounts and followers (S-18). */
  load(): Promise<SocialData>;
}

export interface SettingsRepository {
  /**
   * Settings → Компания values in force now (target ticket, modifiers,
   * validity, travel per city). Null in the demo: the prototype keeps them
   * on the device, as in Phase A.
   */
  company(): Promise<CompanySettings | null>;
  /**
   * Services, base and B2B prices and the price-test steps in force now
   * (`services`, `price_steps`). Null in the demo: the screens use the demo list.
   */
  priceList(): Promise<PriceList | null>;
  /** Settings → Компания → «Реквизиты»: the legal data in force now (B-48a). Null in the demo. */
  legal(): Promise<CompanyLegal | null>;
  /** The review request's delay and Google link in force now (B-26b). Null in the demo. */
  reviewRules(): Promise<ReviewRules | null>;
  /** Settings → Server: the server's recorded health (B-44b). Null in the demo. */
  serverHealth(): Promise<ServerHealthLive | null>;
  /** Settings → Server: the updater agent's state, the update history and the newest command (B-43b-2). Null in the demo. */
  serverUpdates(): Promise<ServerUpdatesLive | null>;
  /** Settings → Компания → fuel and cars (`travel.fuel`, B-49b). Null in the demo. */
  fuel(): Promise<FuelSettingsData | null>;
  /** Settings → Компания → working hours and holidays (C-02). Null in the demo. */
  workCalendar(): Promise<WorkCalendarData | null>;
  /** Settings → Компания → measurement templates (C-06). Null in the demo. */
  measurementTemplates(): Promise<StoredMeasurementTemplates | null>;
}

export interface ReportsRepository {
  /** Records the report builder sums (S-22). */
  load(): Promise<ReportsData>;
  /**
   * Журнал и копии (S-21, B-39b): one day of the journal and the backup runs. The owner's
   * alone: with the database anyone else is refused before anything is read.
   */
  journal(day?: string | null): Promise<JournalData>;
}

export interface Repositories {
  source: DataSource;
  orders: OrdersRepository;
  jobs: JobsRepository;
  quotes: QuotesRepository;
  finance: FinanceRepository;
  goals: GoalsRepository;
  team: TeamRepository;
  partners: PartnersRepository;
  mailing: MailingRepository;
  metrics: MetricsRepository;
  marketing: MarketingRepository;
  portfolio: PortfolioRepository;
  contractor: ContractorRepository;
  social: SocialRepository;
  reports: ReportsRepository;
  settings: SettingsRepository;
}
