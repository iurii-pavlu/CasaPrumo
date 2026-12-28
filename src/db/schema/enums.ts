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

/** What a contractor does (`ContractorWork` in src/demo/types.ts): ads, content or both (B-11). */
export const contractorWork = pgEnum("contractor_work", ["ads", "content"]);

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
// `offsite` (B-36b): the encrypted copy at the second provider, one row per state change and per
// base backup that became complete there.
export const backupKind = pgEnum("backup_kind", [
  "full",
  "wal",
  "files",
  "verify",
  "restore_test",
  "offsite",
]);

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

/** `campaigns.channel` (`campaignChannels` in src/features/marketing/campaign-logic.ts; docs/UTM.md). */
export const campaignChannel = pgEnum("campaign_channel", ["meta", "google_ads", "google_maps", "other"]);

/** How a day of `ad_spend_daily` was entered (C-04); `api`: read from the platform (C-20, C-23). */
export const adSpendSource = pgEnum("ad_spend_source", ["manual", "csv", "api"]);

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
export const serviceUnit = pgEnum("service_unit", ["piece", "meter", "point", "job", "square_meter"]);

/** What is done: decides the verb of the PT-BR client message and the payment line of the PDF (B-50). */
export const serviceWork = pgEnum("service_work", ["installation", "washing"]);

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

/** What a measurement set is taken for (C-06; `measurementJobTypes` in src/lib/measurements.ts). */
export const measurementJobType = pgEnum("measurement_job_type", [
  "curtains_blinds",
  "tv_mount",
  "furniture_assembly",
]);

/** The unit a value was typed in (C-06); the value itself is always whole millimetres. */
export const measurementUnit = pgEnum("measurement_unit", ["mm", "cm", "m"]);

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

/**
 * Only `confirmed` payments count towards an order (invariant 2). `reversed` =
 * cancelled by the owner as recorded by mistake (S1): it counts for nothing.
 * Money given back is a refund (`payment_refunds`), not a reversed payment.
 */
export const paymentStatus = pgEnum("payment_status", ["pending", "confirmed", "reversed"]);

/** Where a refund was read from (S1): a Pix devolução in the bank's record, or typed by the owner. */
export const refundSource = pgEnum("refund_source", ["bank", "owner"]);

/**
 * What the owner decided for the order after a refund (S1, the owner's rule 2).
 * `none`: the refund needs no decision on an order: a Pix on no order sent
 * back, or money above the order's amount given back.
 */
export const refundOrderAction = pgEnum("refund_order_action", [
  "reduce_amount",
  "await_payment",
  "close_order",
  "none",
]);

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
/**
 * What a `partner_commissions` row is (B-42d): the commission accrued when
 * the order was paid, the owner's correction (plus or minus) on it, or a
 * top-up when more of the order's money arrives later (B-42e; the value is
 * here already because a value added by ALTER TYPE cannot be used in the
 * same migration run).
 */
export const commissionKind = pgEnum("commission_kind", ["accrual", "correction", "top_up"]);

/**
 * S1c (docs/plans/s1-refunds.md § "Overpayments"): an installer's pay or a partner's commission
 * already paid out for an order that is no longer paid (or no longer owes that much).
 */
export const overpaymentKind = pgEnum("overpayment_kind", ["installer", "partner"]);
/** `open` waits for the owner; `withheld` / `waived` are the owner's decision (S1c-2); `closed`: owed again. */
export const overpaymentStatus = pgEnum("overpayment_status", ["open", "withheld", "waived", "closed"]);

// ── Core schema part 3b (B-05b): messaging, service, goals, operations, metrics ──
// Values match the Phase A types where the panel has them (src/demo/*.ts); `enums.test.ts` keeps them equal.

/** Marketing messages need the client's consent (invariant 5); service messages go to active orders. */
export const messageKind = pgEnum("message_kind", ["marketing", "service"]);

/** A prepared wa.me chat: the owner opens it, sends in WhatsApp and marks it (`MailingStatus`). */
export const messageStatus = pgEnum("message_status", ["prepared", "opened", "sent_marked"]);

/** Quote follow-ups at +24 h and +72 h (BACKEND §4.3, `FollowUpKind`). */
export const followUpKind = pgEnum("follow_up_kind", ["retorno_24h", "ultimo_72h"]);

/** `FollowUpStatus` in src/demo/leads.ts; `cancelled` when the client answered before it was due. */
export const followUpStatus = pgEnum("follow_up_status", ["pending", "sent_marked", "cancelled"]);

/** Review request after payment (BACKEND §4.4, B-26). */
export const reviewRequestStatus = pgEnum("review_request_status", [
  "queued",
  "sent",
  "received",
  "cancelled",
]);

/** `CaseType` and `CaseStatus` in src/demo/cases.ts. */
export const caseType = pgEnum("case_type", ["complaint", "warranty"]);

export const caseStatus = pgEnum("case_status", ["open", "in_progress", "resolved"]);

export const reviewPlatform = pgEnum("review_platform", ["google"]);

/** `KeyResult["unit"]` in src/demo/types.ts: how the KR's numbers are stored and shown. */
export const krUnit = pgEnum("kr_unit", ["count", "percent", "moneyCents", "boolean"]);

/** `TaskStatus` in src/demo/goals-week.ts. */
export const taskStatus = pgEnum("task_status", ["todo", "in_progress", "scheduled", "done"]);

/** `tasks.source`: typed by a person, or an approved Planner draft (BACKEND §2). */
export const taskSource = pgEnum("task_source", ["manual", "planner_draft"]);

/** Why stock moved. `opening` is the first count of an item. */
export const stockReason = pgEnum("stock_reason", ["opening", "purchase", "job_use", "return", "adjustment"]);

/** Funnel steps of the one event stream (BACKEND §20.1). */
export const funnelStage = pgEnum("funnel_stage", [
  "dialog_started",
  "lead_qualified",
  "quote_sent",
  "quote_accepted",
  "paid",
  "review_5star",
  "repeat_order",
  "referral_lead",
]);

/** What ManyChat reports at a step of the Instagram Direct bot (BACKEND §21, C-09). */
export const botEvent = pgEnum("bot_event", [
  "started",
  "step",
  "wa_clicked",
  "human_requested",
  "out_of_area",
]);

/** Where a bot conversation stands: the last of its outcomes, `active` before any (C-09). */
export const botConversationStatus = pgEnum("bot_conversation_status", [
  "active",
  "wa_clicked",
  "human_requested",
  "out_of_area",
]);

/** What wrote the event: the app (a person's action), the Instagram bot, a webhook, a job. */
export const metricEventSource = pgEnum("metric_event_source", ["app", "bot", "webhook", "job"]);

/** The client's answer about job photos in marketing (`photoConsentAnswers`, C-03). No row means «no». */
export const photoConsentAnswer = pgEnum("photo_consent_answer", ["no", "anonymous"]);

/** How the client answered (`photoConsentVias`, C-03): `on_site` is the installer's phone before Finish. */
export const photoConsentVia = pgEnum("photo_consent_via", ["on_site", "whatsapp", "phone", "in_person"]);

// ── AI visibility (C-21, BACKEND §22); values match src/lib/ai-visibility.ts ──

/** Assistants whose answers are checked; C-25 asks the same ones over their APIs. */
export const aiEngine = pgEnum("ai_engine", ["chatgpt", "gemini", "perplexity", "claude"]);

/** The language a question is asked in. */
export const aiPromptLang = pgEnum("ai_prompt_lang", ["pt", "en"]);
