/**
 * Finance ledger behind S-14 (docs/03_screens.md), shaped like
 * `ledger_entries` in docs/BACKEND.md §2. Invented demo data (LGPD).
 *
 * The entries are chosen so that every screen agrees (A-23 "done when"):
 * - week 30/11–06/12: income R$ 4.870, expenses R$ 1.750 (Goals finance card);
 * - sprint profit since 26/11: R$ 5.640 (Goals launch condition);
 * - cash now R$ 8.430 and +R$ 980 today (top bar);
 * - ad spend of the week R$ 600 = Meta + Google Ads rows on Marketing.
 * Order-linked income uses the paid orders of src/demo/orders.ts with the
 * same amount and city. #0147 (Beatriz, paid today) lives on the installer's
 * day and the Marketing events, not in the Orders pipeline.
 * Money is integer centavos; investments move cash but stay out of P&L.
 */
import type { ChannelId } from "./marketing";
import type { CityId, LocalizedText } from "./types";

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

export type LedgerType = "income" | "expense" | "investment";

/** Categories of docs/PLANNER_DEV.md Appendix A. */
export const ledgerCategories = {
  income: ["services", "measurementVisit"],
  expense: ["ads", "consumables", "fuel", "tools", "software", "protection", "taxes", "payouts", "other"],
  investment: ["tools", "other"],
} as const satisfies Record<LedgerType, readonly string[]>;

export type LedgerCategory = (typeof ledgerCategories)[LedgerType][number];

export const paymentMethods = ["pix", "card", "cash", "boleto"] as const;
export type PaymentMethod = (typeof paymentMethods)[number];

/**
 * How a ledger row or a payout was paid. A bank transfer exists only in the
 * database (`payment_method`, B-06b); the screens show it but do not offer it.
 */
export type LedgerMethod = PaymentMethod | "transfer";

/** Service lines for the P&L breakdown. */
export type ServiceKind = "curtains" | "blinds" | "tvMount" | "furniture" | "measurementVisit";

export interface LedgerEntry {
  id: string;
  /** ISO date, São Paulo. */
  date: string;
  type: LedgerType;
  category: LedgerCategory;
  /** Always positive; the type gives the sign. */
  amountCents: number;
  method: LedgerMethod;
  description: LocalizedText;
  /** `orders.number`; absent for entries without an order. */
  orderNumber?: string;
  /** Receipt attached (`attachment_id` not null). */
  receipt: boolean;
  /** Dimensions for the P&L breakdown; absent means "not allocated". */
  cityId?: CityId;
  channel?: ChannelId;
  /** `people[].id` from company.ts: who did the work or spent the money. */
  personId?: string;
  service?: ServiceKind;
  /** Booked by a payment (a Pix) or a payout: changed with that record, never by hand (B-27). */
  linked?: "payment" | "payout";
  /** `updated_at` of the stored row (B-27): an edit names the version it was made on. */
  version?: string;
  /** The owner's own words on a stored row ("" when the row only names its category), for an edit. */
  note?: string;
  /**
   * With the database, for the owner (S1e): the income row of a confirmed
   * payment, with what «Возврат» and «Отменить запись» need. The server checks
   * everything again; these figures only fill the form and name what the
   * screen showed.
   */
  payment?: LedgerPayment;
  /** With the database, for the owner (S1e): a refund's minus line, for «Отменить возврат». */
  refund?: LedgerRefund;
}

export interface LedgerPayment {
  id: string;
  amountCents: number;
  /** The payment less its live refunds: the most «Возврат» may give back. */
  refundableCents: number;
  /** São Paulo day it came in: a refund goes back on or after it. */
  paidOn: string;
  /** False for a Pix still in «Pix без заказа». */
  onOrder: boolean;
  /** Its order's received money above the order's amount (0 or more), or null with no order. */
  surplusCents: number | null;
  /** The money its order holds now, this payment included; null with no order. */
  orderReceivedCents: number | null;
  /** Its order's amount; null with no order. */
  orderFinalCents: number | null;
  /** «Отменить запись» may be offered: typed by the owner or matched from the inbox, no live refund. */
  reversible: boolean;
  /** Why «Отменить запись» is not offered: a Pix by its own QR, a live refund, a Pix on no order. */
  reverseBlockedBy: "bank_pix" | "has_refunds" | "refund_final" | "no_order" | null;
  /** What the bank's own record has already given back from this payment (S1d). */
  bankRefundedCents: number;
}

export interface LedgerRefund {
  id: string;
  amountCents: number;
  /** The owner's refund with «ждать доплату» or «ничего»: «Отменить возврат» may be offered. */
  cancellable: boolean;
  /** False for a refund of a Pix on no order: cancelled, the money goes back to «Pix без заказа». */
  onOrder: boolean;
  /**
   * S1e-2e: what «Изменить решение» needs when the refund's order still waits for its money and the
   * refund is «ждать доплату» or a bank refund not decided yet; null otherwise.
   */
  decision: {
    /** The decision the screen shows: «ждать доплату», or null for a bank refund not decided yet. */
    current: "await_payment" | null;
    /** A bank refund not decided yet on an order the client has paid again: only «ждать доплату». */
    paidAgain: boolean;
    /** The order's status now: what «уменьшить сумму» turns it into depends on it. */
    orderStatus: "job_scheduled" | "awaiting_payment" | "partially_paid" | "paid";
    orderNumber: string;
    orderReceivedCents: number;
    orderFinalCents: number;
  } | null;
}

/** Periods of the Finance screen. */
export const financePeriods = {
  week: { from: "2026-11-30", to: "2026-12-06" },
  month: { from: "2026-12-01", to: "2026-12-07" },
  sprint: { from: "2026-11-26", to: "2026-12-07" },
} as const;

export type FinancePeriodId = keyof typeof financePeriods;

/** Cash before the first entry of the sprint (26/11 morning). */
export const openingCashCents = 344_000;

/**
 * Monthly DAS under MEI for services. Demo estimate only: the real value
 * comes from `tax_rules` (Phase D) and must be confirmed with the accountant.
 */
export const dasMeiMonthlyCents = 8_605;

/**
 * Tax regime, shaped like a `tax_rules` row (docs/BACKEND.md §2): versioned by
 * `effectiveFrom`, every figure an estimate to confirm with the accountant.
 * MEI pays a fixed DAS per month (competence), due on day 20 of the next
 * month; the yearly revenue ceiling is R$ 81.000 (R$ 6.750 per month of
 * activity in the year the MEI opens). The next regime is informative only.
 */
export interface TaxRule {
  regime: "MEI";
  effectiveFrom: string;
  dasMonthlyCents: number;
  /** Day of the month after the competence when the DAS is due. */
  dasDueDay: number;
  annualRevenueLimitCents: number;
  /** Ceiling per month of activity in the year the MEI opens. */
  monthlyRevenueLimitFirstYearCents: number;
  /** Yearly MEI declaration (DASN-SIMEI) deadline for the previous year, MM-DD. */
  annualDeclarationDue: string;
  /** First competence with a DAS: the month the MEI opened (YYYY-MM). */
  firstCompetence: string;
  /** Planned move (docs/PLANNER_DEV.md §2): ME/LTDA under Simples Nacional, Anexo III. */
  next: { regime: "SIMPLES_III"; firstBracketRateBp: number };
}

export const taxRule: TaxRule = {
  regime: "MEI",
  effectiveFrom: "2026-01-01",
  dasMonthlyCents: dasMeiMonthlyCents,
  dasDueDay: 20,
  annualRevenueLimitCents: 8_100_000,
  monthlyRevenueLimitFirstYearCents: 675_000,
  annualDeclarationDue: "05-31",
  firstCompetence: "2026-11",
  next: { regime: "SIMPLES_III", firstBracketRateBp: 600 },
};

/**
 * Pay model of a person, shaped like `pay_models` (docs/BACKEND.md §2). The
 * installer is an MEI subcontractor paid a share of each paid job
 * (docs/PLANNER_DEV.md §2); the rate lives in Settings → Company (A-28).
 */
export interface PayModel {
  personId: string;
  type: "fixed" | "fixed_plus_bonus" | "pct_of_job";
  effectiveFrom: string;
  /** `pct_of_job`: the share of each paid job, in basis points (with the database). */
  shareBp?: number;
}

export const payModels: readonly PayModel[] = [
  { personId: "installer-1", type: "pct_of_job", effectiveFrom: "2026-11-01" },
];

export type PayoutStatus = "due" | "paid";

/** One payout, shaped like `payouts` (docs/BACKEND.md §2). */
export interface Payout {
  id: string;
  personId: string;
  /** Pay period, ISO dates. */
  period: { from: string; to: string };
  /**
   * Jobs done in the period so far, the installer app's monthly count. The
   * December ledger has fewer paid installer jobs (5): a seed gap left to the
   * A-36 cross-screen check; Phase B accrues from paid jobs × pay model.
   */
  jobs: number;
  /** Accrued so far, integer centavos. */
  accruedCents: number;
  /** Planned payout day. */
  dueDate: string;
  status: PayoutStatus;
  paidOn?: string;
  method?: LedgerMethod;
  /** Proof attached (`proof_file_id` not null). */
  proof?: boolean;
  /**
   * S1e-2f: changes that are not an order's accrual (`payout_adjustments`), oldest first: an
   * overpayment withheld (below 0) or the part of it given back (above 0), with the reason.
   */
  adjustments?: readonly PayoutAdjustment[];
}

export interface PayoutAdjustment {
  id: string;
  amountCents: number;
  reason: string;
  /** The order of the overpayment it withholds or gives back. */
  orderNumber: string;
}

/**
 * December payout of the installer: 11 jobs, R$ 2.420, paid on 05/01, the
 * figures of the installer app (docs/mockups/Workshop.dc.html). The accrual
 * enters costs on the payout day (cash basis), so it is not in the ledger
 * yet. Phase B computes it from paid jobs and the pay model.
 */
export const payouts: readonly Payout[] = [
  {
    id: "po-installer-1-2026-12",
    personId: "installer-1",
    period: { from: "2026-12-01", to: "2026-12-31" },
    jobs: 11,
    accruedCents: 242_000,
    dueDate: "2027-01-05",
    status: "due",
  },
];

const BLU: CityId = "blumenau";
const BC: CityId = "balneario-camboriu";
const INSTALLER = "installer-1";
const OWNER = "owner";

export const ledgerEntries: readonly LedgerEntry[] = [
  // Before the finance week (sprint started Thu 26/11)
  {
    id: "le-01",
    date: "2026-11-26",
    type: "investment",
    category: "tools",
    amountCents: 65_000,
    method: "card",
    description: t("Перфоратор SDS для бетона", "Martelete SDS para concreto"),
    receipt: true,
    personId: INSTALLER,
  },
  {
    id: "le-02",
    date: "2026-11-27",
    type: "income",
    category: "services",
    amountCents: 118_000,
    method: "pix",
    description: t("Оплата заказа · Rafael", "Pagamento do pedido · Rafael"),
    orderNumber: "#0125",
    receipt: true,
    cityId: BLU,
    channel: "meta",
    personId: INSTALLER,
    service: "curtains",
  },
  {
    id: "le-03",
    date: "2026-11-27",
    type: "expense",
    category: "consumables",
    amountCents: 16_000,
    method: "card",
    description: t("Дюбели Fischer и шурупы", "Buchas Fischer e parafusos"),
    receipt: true,
    personId: INSTALLER,
  },
  {
    id: "le-04",
    date: "2026-11-28",
    type: "income",
    category: "services",
    amountCents: 76_000,
    method: "pix",
    description: t("Оплата заказа · Mariana", "Pagamento do pedido · Mariana"),
    orderNumber: "#0126",
    receipt: true,
    cityId: BC,
    channel: "googleMaps",
    personId: INSTALLER,
    service: "blinds",
  },
  {
    id: "le-05",
    date: "2026-11-28",
    type: "expense",
    category: "fuel",
    amountCents: 14_000,
    method: "card",
    description: t("Бензин, Блуменау — Балнеариу-Камбориу", "Gasolina, Blumenau — Balneário Camboriú"),
    receipt: true,
    personId: INSTALLER,
  },
  {
    id: "le-06",
    date: "2026-11-29",
    type: "expense",
    category: "ads",
    amountCents: 10_000,
    method: "card",
    description: t("Meta Ads · Блуменау, 26–29/11", "Meta Ads · Blumenau, 26–29/11"),
    receipt: true,
    cityId: BLU,
    channel: "meta",
  },
  // Finance week 30/11–06/12
  {
    id: "le-07",
    date: "2026-11-30",
    type: "income",
    category: "services",
    amountCents: 92_000,
    method: "pix",
    description: t("Оплата заказа · Gustavo", "Pagamento do pedido · Gustavo"),
    orderNumber: "#0127",
    receipt: true,
    cityId: BLU,
    channel: "referrals",
    personId: INSTALLER,
    service: "tvMount",
  },
  {
    id: "le-08",
    date: "2026-12-01",
    type: "income",
    category: "services",
    amountCents: 65_000,
    method: "pix",
    description: t("Оплата заказа · Camila", "Pagamento do pedido · Camila"),
    orderNumber: "#0128",
    receipt: true,
    cityId: BC,
    channel: "meta",
    personId: INSTALLER,
    service: "furniture",
  },
  {
    id: "le-09",
    date: "2026-12-01",
    type: "income",
    category: "measurementVisit",
    amountCents: 15_000,
    method: "pix",
    description: t("Выезд на замер · Helena", "Visita técnica · Helena"),
    orderNumber: "#0144",
    receipt: true,
    cityId: BLU,
    channel: "partnersB2b",
    personId: OWNER,
    service: "measurementVisit",
  },
  {
    id: "le-10",
    date: "2026-12-01",
    type: "expense",
    category: "consumables",
    amountCents: 23_000,
    method: "card",
    description: t("Дюбели Fischer Duopower, свёрла", "Buchas Fischer Duopower, brocas"),
    receipt: true,
    personId: INSTALLER,
  },
  {
    id: "le-11",
    date: "2026-12-01",
    type: "expense",
    category: "software",
    amountCents: 18_000,
    method: "card",
    description: t("Google Workspace и Canva, декабрь", "Google Workspace e Canva, dezembro"),
    receipt: true,
  },
  {
    id: "le-12",
    date: "2026-12-02",
    type: "income",
    category: "measurementVisit",
    amountCents: 15_000,
    method: "pix",
    description: t("Выезд на замер · Carlos", "Visita técnica · Carlos"),
    orderNumber: "#0143",
    receipt: true,
    cityId: BLU,
    channel: "referrals",
    personId: OWNER,
    service: "measurementVisit",
  },
  {
    id: "le-13",
    date: "2026-12-02",
    type: "expense",
    category: "fuel",
    amountCents: 17_000,
    method: "card",
    description: t("Бензин, неделя", "Gasolina, semana"),
    receipt: true,
    personId: INSTALLER,
  },
  {
    id: "le-14",
    date: "2026-12-03",
    type: "income",
    category: "services",
    amountCents: 78_400,
    method: "pix",
    description: t("Оплата заказа · Eduardo", "Pagamento do pedido · Eduardo"),
    orderNumber: "#0129",
    receipt: true,
    cityId: BLU,
    channel: "googleMaps",
    personId: INSTALLER,
    service: "curtains",
  },
  {
    id: "le-15",
    date: "2026-12-03",
    type: "expense",
    category: "consumables",
    amountCents: 15_000,
    method: "pix",
    description: t("Шурупы и кабель-канал", "Parafusos e canaleta"),
    receipt: true,
    personId: INSTALLER,
  },
  {
    id: "le-16",
    date: "2026-12-04",
    type: "income",
    category: "services",
    amountCents: 70_000,
    method: "pix",
    description: t("Оплата заказа · Larissa", "Pagamento do pedido · Larissa"),
    orderNumber: "#0130",
    receipt: true,
    cityId: BC,
    channel: "partnersB2b",
    personId: INSTALLER,
    service: "blinds",
  },
  {
    id: "le-17",
    date: "2026-12-04",
    type: "income",
    category: "services",
    amountCents: 35_000,
    method: "pix",
    description: t("Pix без заказа · плательщик J. S.", "Pix sem pedido · pagador J. S."),
    receipt: false,
  },
  {
    id: "le-18",
    date: "2026-12-04",
    type: "expense",
    category: "protection",
    amountCents: 12_000,
    method: "cash",
    description: t("Плёнка для пола и бахилы", "Lona para piso e propés"),
    receipt: false,
    personId: INSTALLER,
  },
  {
    id: "le-19",
    date: "2026-12-05",
    type: "income",
    category: "services",
    amountCents: 69_000,
    method: "pix",
    description: t("Оплата заказа · Fernanda", "Pagamento do pedido · Fernanda"),
    orderNumber: "#0131",
    receipt: true,
    cityId: BLU,
    channel: "referrals",
    personId: INSTALLER,
    service: "tvMount",
  },
  {
    id: "le-20",
    date: "2026-12-05",
    type: "expense",
    category: "fuel",
    amountCents: 12_000,
    method: "cash",
    description: t("Платная дорога и бензин", "Pedágio e gasolina"),
    receipt: false,
    personId: INSTALLER,
  },
  {
    id: "le-21",
    date: "2026-12-05",
    type: "expense",
    category: "tools",
    amountCents: 18_000,
    method: "card",
    description: t("Свёрла SDS по бетону, набор", "Brocas SDS para concreto, jogo"),
    receipt: true,
    personId: INSTALLER,
  },
  {
    id: "le-22",
    date: "2026-12-06",
    type: "income",
    category: "services",
    amountCents: 47_600,
    method: "pix",
    description: t("Pix без заказа · плательщик R. M.", "Pix sem pedido · pagador R. M."),
    receipt: false,
  },
  {
    id: "le-23",
    date: "2026-12-06",
    type: "expense",
    category: "ads",
    amountCents: 21_000,
    method: "card",
    description: t("Meta Ads · Блуменау, неделя", "Meta Ads · Blumenau, semana"),
    receipt: true,
    cityId: BLU,
    channel: "meta",
  },
  {
    id: "le-24",
    date: "2026-12-06",
    type: "expense",
    category: "ads",
    amountCents: 24_000,
    method: "card",
    description: t("Meta Ads · Балнеариу-Камбориу, неделя", "Meta Ads · Balneário Camboriú, semana"),
    receipt: true,
    cityId: BC,
    channel: "meta",
  },
  {
    id: "le-25",
    date: "2026-12-06",
    type: "expense",
    category: "ads",
    amountCents: 9_000,
    method: "card",
    description: t("Google Ads · Блуменау, неделя", "Google Ads · Blumenau, semana"),
    receipt: true,
    cityId: BLU,
    channel: "googleAds",
  },
  {
    id: "le-26",
    date: "2026-12-06",
    type: "expense",
    category: "ads",
    amountCents: 6_000,
    method: "card",
    description: t("Google Ads · Балнеариу-Камбориу, неделя", "Google Ads · Balneário Camboriú, semana"),
    receipt: true,
    cityId: BC,
    channel: "googleAds",
  },
  // Today, Mon 07/12
  {
    id: "le-27",
    date: "2026-12-07",
    type: "income",
    category: "services",
    amountCents: 98_000,
    method: "pix",
    description: t("Оплата заказа · Beatriz", "Pagamento do pedido · Beatriz"),
    orderNumber: "#0147",
    receipt: true,
    cityId: BC,
    channel: "meta",
    personId: INSTALLER,
    service: "curtains",
  },
];

/**
 * Pix received without a known order (docs/BACKEND.md §4.4 "Unmatched Pix"),
 * shaped like `unmatched_payments` joined to `payments`. The money is already
 * income in the ledger (cash basis), so each row points at its ledger entry;
 * matching it to an order updates that same entry, never adds a second one.
 * Payer names are masked as the bank sends them; invented demo data.
 */
export interface UnmatchedPix {
  id: string;
  /** `ledger_entries.id` of the income this Pix already created. */
  ledgerEntryId: string;
  /** Received at, São Paulo time. */
  receivedAt: string;
  /** `payments.payer_name_masked`. */
  payerMasked: string;
  /**
   * Why the booking could not match it: no txid (manual Pix to the key), a txid we do not know, or a
   * charge already closed (expired, withdrawn or paid, or its order no longer waiting).
   */
  reason: "no_txid" | "unknown_txid" | "charge_closed";
  /** Set once matched (`resolved_by`, `resolved_at`). */
  resolvedBy?: string;
  resolvedAt?: string;
}

export const unmatchedPix: readonly UnmatchedPix[] = [
  {
    id: "um-01",
    ledgerEntryId: "le-17",
    receivedAt: "2026-12-04T19:12:00-03:00",
    payerMasked: "J. S.",
    reason: "no_txid",
  },
  {
    id: "um-02",
    ledgerEntryId: "le-22",
    receivedAt: "2026-12-06T10:47:00-03:00",
    payerMasked: "R. M.",
    reason: "no_txid",
  },
];

/**
 * Service invoices (NFS-e) issued for paid orders, for the accountant
 * package (docs/BACKEND.md §4.8). Invented numbers; Phase B reads them from
 * `orders.nfse_status` and the issuing service. #0147 was paid today and has
 * no NFS-e yet, which the package flags.
 */
export const nfseByOrder: Readonly<Record<string, string>> = {
  "#0125": "000031",
  "#0126": "000032",
  "#0127": "000033",
  "#0128": "000034",
  "#0144": "000035",
  "#0143": "000036",
  "#0129": "000037",
  "#0130": "000038",
  "#0131": "000039",
};

export type AccountantPackageStatus = "draft" | "approved";

/**
 * Monthly package for the accountant (docs/BACKEND.md §4.8): built on day 3
 * of the next month as a draft; the owner checks and approves it, then it is
 * emailed (SMTP comes in Phase B). Months are competence months, YYYY-MM.
 */
export interface AccountantPackage {
  month: string;
  status: AccountantPackageStatus;
  approvedBy?: string;
  approvedOn?: string;
}

/** Day of the next month when the draft is built, moved to a business day (setting in Phase B). */
export const accountantPackageBuildDay = 3;

export const accountantPackages: readonly AccountantPackage[] = [
  { month: "2026-11", status: "draft" },
  { month: "2026-12", status: "draft" },
];
