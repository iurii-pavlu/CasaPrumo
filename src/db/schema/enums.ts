/**
 * PostgreSQL enums of core schema part 1 (B-02). Values match the Phase A types
 * they replace (src/demo/types.ts, src/demo/journal.ts, src/demo/backups.ts,
 * src/lib/permissions.ts); `enums.test.ts` keeps the role, module and locale
 * lists equal to the app's. Adding a value later is a forward-only
 * `ALTER TYPE … ADD VALUE` migration.
 */
import { pgEnum } from "drizzle-orm/pg-core";

export const userRole = pgEnum("user_role", ["owner", "manager", "installer", "contractor", "accountant"]);

/** Modules of the role matrix (`ShellPage` in src/lib/permissions.ts). */
export const appModule = pgEnum("app_module", [
  "goals",
  "orders",
  "jobs",
  "finance",
  "team",
  "marketing",
  "metrics",
  "social",
  "partners",
  "mailing",
  "reports",
  "partner-panel",
  "settings",
]);

/** «Приглашён», «Активен», «Отключён» in Settings → Пользователи и права. */
export const userStatus = pgEnum("user_status", ["invited", "active", "inactive"]);

export const userLocale = pgEnum("user_locale", ["ru", "pt-BR"]);

/** docs/BACKEND.md §8.1 */
export const auditActorType = pgEnum("audit_actor_type", ["user", "system", "job", "webhook", "agent"]);

export const auditSection = pgEnum("audit_section", [
  "goals",
  "orders",
  "jobs",
  "finance",
  "team",
  "marketing",
  "social",
  "partners",
  "mailing",
  "reports",
  "settings",
  "auth",
]);

export const auditChannel = pgEnum("audit_channel", ["web", "phone", "api", "webhook", "schedule", "agent"]);

export const auditResult = pgEnum("audit_result", ["ok", "error"]);

/** `job_runs.status` (B-07) and `backup_runs.status` (B-36): same words as the Phase A backup cards. */
export const runStatus = pgEnum("run_status", ["running", "ok", "failed"]);

/** docs/BACKEND.md §9 */
export const backupKind = pgEnum("backup_kind", ["full", "wal", "files", "verify", "restore_test"]);

// ── Core schema part 2 (B-04): clients, sales, pricing, orders and jobs ──
// Values match the Phase A types (src/demo/*.ts); `enums.test.ts` keeps the lists equal.

/** `clients.access_status`: building access for the installer (`AccessStatus`). */
export const accessStatus = pgEnum("access_status", ["cleared", "pending", "house"]);

/** `clients.channel` (`Channel`). */
export const clientChannel = pgEnum("client_channel", ["B2C", "B2B"]);

/** `clients.source` and `leads.source` (`leadSources` in src/demo/leads.ts; BACKEND §2, §22). */
export const leadSource = pgEnum("lead_source", [
  "ig_ads",
  "google_ads",
  "google_maps",
  "instagram_dm",
  "site",
  "referral",
  "partner",
  "ai_assistant",
  "other",
]);

/** How the client agreed to mailings (`ConsentSource`, invariant 5). */
export const consentSource = pgEnum("consent_source", ["whatsapp", "leadForm", "afterJob"]);

/** A lead until it becomes an order, is lost or turns out to be a repeat. */
export const leadStatus = pgEnum("lead_status", ["open", "converted", "lost", "duplicate"]);

/** `partnerTypes` in src/demo/partners.ts. */
export const partnerType = pgEnum("partner_type", [
  "designer",
  "architect",
  "curtainShop",
  "store",
  "factory",
]);

/** `partnerStatuses` in src/demo/partners.ts. */
export const partnerStatus = pgEnum("partner_status", ["active", "prospect", "paused"]);

/** What one `qty` of a service is. */
export const serviceUnit = pgEnum("service_unit", ["piece", "meter", "point", "job"]);

/** The price test steps (`priceTestSteps` in src/demo/price-test.ts). */
export const priceStepCode = pgEnum("price_step_code", ["base", "plus20", "plus40", "plus60", "b2b"]);

/** The client's answer to a quote; null while it waits. */
export const quoteResponse = pgEnum("quote_response", ["accepted", "refused"]);

/** Why a quote was refused or an order lost (`refusalReasons`, PLANNER_DEV Appendix A). */
export const refusalReason = pgEnum("refusal_reason", [
  "too_expensive",
  "chose_another",
  "postponed",
  "timing",
  "not_our_profile",
  "no_reply",
]);

/**
 * Order pipeline. The six board columns (`orderStatuses`) plus the states
 * between the job and the money: finished and waiting for the Pix, and
 * partially paid (invariant 2).
 */
export const orderStatus = pgEnum("order_status", [
  "new_lead",
  "quote_sent",
  "visit_scheduled",
  "job_scheduled",
  "awaiting_payment",
  "partially_paid",
  "paid",
  "lost",
]);

export const paymentMethod = pgEnum("payment_method", ["pix", "cash", "card", "transfer"]);

export const nfseStatus = pgEnum("nfse_status", ["not_issued", "issued", "cancelled"]);

/** Review request after payment (BACKEND §4.4); `not_yet` and `sent` as on the Jobs screen. */
export const reviewStatus = pgEnum("review_status", ["not_yet", "sent", "received"]);

// ── Core schema part 3a (B-05a): money ──
// Payment methods reuse `payment_method` above; ledger types and categories
// match src/demo/finance.ts (PLANNER_DEV Appendix A), `enums.test.ts` keeps them equal.

/** A Pix charge (`cob`) at the bank: one active per order (invariant 3). */
export const pixChargeStatus = pgEnum("pix_charge_status", ["active", "paid", "expired", "cancelled"]);

/** Who issued the charge: Banco Inter, or the mock adapter until the account exists. */
export const pixProvider = pgEnum("pix_provider", ["inter", "mock"]);

/** Only `confirmed` payments count towards an order (invariant 2); `reversed` = Pix devolução or chargeback. */
export const paymentStatus = pgEnum("payment_status", ["pending", "confirmed", "reversed"]);

/** Why a received Pix could not be matched to a charge (BACKEND §4.4). */
export const unmatchedReason = pgEnum("unmatched_reason", [
  "no_txid",
  "unknown_txid",
  "charge_closed",
  "other",
]);

export const ledgerType = pgEnum("ledger_type", ["income", "expense", "investment"]);

/** All categories of the three types; the database checks which type takes which (`ledgerCategories`). */
export const ledgerCategory = pgEnum("ledger_category", [
  "services",
  "measurementVisit",
  "ads",
  "consumables",
  "fuel",
  "tools",
  "software",
  "protection",
  "taxes",
  "payouts",
  "other",
]);

/** PLANNER_DEV §5 Finance: CLT fixed (+ bonus per order over a threshold), MEI share of the job. */
export const payModelType = pgEnum("pay_model_type", ["fixed", "fixed_plus_bonus", "pct_of_job"]);

export const payoutStatus = pgEnum("payout_status", ["due", "paid"]);

/** Partner commission on a paid order (accrual logic in B-42). */
export const commissionStatus = pgEnum("commission_status", ["accrued", "paid", "cancelled"]);
