/**
 * Repository interfaces (B-06a, B-06b): what a screen may read, whatever the source.
 * Two implementations: the demo set (`demo.ts`) and PostgreSQL (`db/`).
 */
import type { FinanceData } from "@/features/finance/data";
import type { GoalsData } from "@/features/goals/data";
import type { JobsData } from "@/features/jobs/data";
import type { OrdersData } from "@/features/orders/data";
import type { PartnersData } from "@/features/partners/data";
import type { QuoteSource } from "@/features/quote/data";
import type { TeamData } from "@/features/team/data";

export type DataSource = "demo" | "db";

export interface OrdersRepository {
  /** Orders, Clients, Cases, Price test and Follow-ups (S-04…S-09). */
  load(): Promise<OrdersData>;
}

export interface JobsRepository {
  /** Jobs schedule and job cards (S-11, S-12). */
  load(): Promise<JobsData>;
}

export interface QuotesRepository {
  /** Route ids of the orders a quote can be opened for ("0151"). */
  ids(): Promise<string[]>;
  /** The order, client and saved draft behind `/orders/quote/<id>`; null if no such order. */
  load(id: string): Promise<QuoteSource | null>;
}

export interface FinanceRepository {
  /** Ledger, payouts, unmatched Pix and the accountant package (S-14). */
  load(): Promise<FinanceData>;
}

export interface GoalsRepository {
  /** The current sprint's objectives and the week's tasks (S-01). */
  load(): Promise<GoalsData>;
}

export interface TeamRepository {
  /** People, person-card fields, pay models and tools held (S-15). */
  load(): Promise<TeamData>;
}

export interface PartnersRepository {
  /** Partners with their clients' orders and the money received (S-19). */
  load(): Promise<PartnersData>;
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
}
