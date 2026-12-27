/**
 * What the Finance screen reads (B-06b): one bundle the server loads from a
 * repository (`src/server/repositories`), the demo set or the database, and
 * hands to the screen. The shapes are the Phase A view models, so the tabs
 * did not change when the data moved to PostgreSQL. `calendar` (B-06c) holds
 * today, the summary periods, the opening cash and the tax rule.
 */
import { company } from "@/demo/company";
import {
  financePeriods,
  openingCashCents,
  taxRule,
  type AccountantPackage,
  type FinancePeriodId,
  type LedgerEntry,
  type PayModel,
  type Payout,
  type TaxRule,
  type UnmatchedPix,
} from "@/demo/finance";
import type { Client, Order, Person } from "@/demo/types";
import type { OrderPaymentState } from "@/features/orders/data";

/** Dates and settings the Finance tabs count with. */
export interface FinanceCalendar {
  /** The local moment, ISO with the São Paulo offset (a Pix matched now). */
  now: string;
  /** The local day: cash balance, «сегодня», the latest date a row or a payout may take. */
  today: string;
  /** Summary and P&L periods: the last full week, the month and the sprint up to today. */
  periods: Readonly<Record<FinancePeriodId, { from: string; to: string }>>;
  /** Cash on the morning of `on`; the balance adds the ledger from that day. */
  /** The balance on a day; `stored` is false while the owner has not set it (the balance then starts at zero). */
  openingCash: { cents: number; on: string; stored: boolean };
  /** MEI rule; estimates to confirm with the accountant (`tax_rules` comes in Phase D). */
  taxRule: TaxRule;
}

/** The demo set's calendar (Phase A figures). */
export const demoFinanceCalendar: FinanceCalendar = {
  now: company.now,
  today: company.today,
  periods: financePeriods,
  openingCash: { cents: openingCashCents, on: financePeriods.sprint.from, stored: true },
  taxRule,
};

/** A paid order without the installer's pay (`unaccruedOrders`, src/server/payouts/payouts.ts). */
export interface UnaccruedOrder {
  orderId: string;
  orderNumber: string;
  paidOn: string;
  finalAmountCents: number;
  userId: string;
  name: string;
  orderShareBp: number;
  firstModelFrom: string | null;
  /** The first model's share, when it is a percentage; with `amountCents`, what «Начислить» accrues. */
  firstModelShareBp: number | null;
  amountCents: number | null;
}

/**
 * S1c: what was paid out for an order's share that is no longer owed (`overpayments`), for the
 * owner to withhold or waive (S1e-2f). `personId` is the installer's user or the partner.
 */
export interface Overpayment {
  id: string;
  kind: "installer" | "partner";
  personId: string;
  /** The partner's name; an installer is named from `people`. */
  partnerName: string | null;
  orderNumber: string;
  paidCents: number;
  amountCents: number;
  status: "open" | "withheld" | "waived";
  /** The owner's reason, once decided. */
  reason: string | null;
  /** The local day it was written (open) or decided. */
  on: string;
}

export interface FinanceData {
  /** The ledger (`ledger_entries`), newest last as the demo lists it. */
  ledger: readonly LedgerEntry[];
  payouts: readonly Payout[];
  payModels: readonly PayModel[];
  /** «Pix без заказа»: received Pix that matched no charge. */
  unmatchedPix: readonly UnmatchedPix[];
  /** NFS-e of the paid orders, by order number (accountant package). */
  nfseByOrder: Readonly<Record<string, string>>;
  /** Months of the accountant package, oldest first; the tab opens on the first. */
  accountantPackages: readonly AccountantPackage[];
  /** Orders a ledger row, a Pix match or a new entry can point at. */
  orders: readonly Order[];
  clients: readonly Client[];
  /** People named on the screen (payouts, P&L by person). */
  people: readonly Person[];
  calendar: FinanceCalendar;
  /**
   * Orders that may take a Pix from the inbox, by number, with what each still
   * owes (B-25c): the owner's alone, from the database; empty in the demo, where
   * the Pix tab works from the ledger.
   */
  payments: Readonly<Record<string, OrderPaymentState>>;
  /**
   * True when the data comes from the database: a new, changed or deleted
   * ledger row is saved there (B-27). False in the demo, where changes stay on
   * this page.
   */
  onServer: boolean;
  /**
   * Paid orders on which an installer got no pay because no pay model was in
   * force when they were paid (B-47 B2): the owner's alone, from the database.
   */
  unaccrued?: readonly UnaccruedOrder[];
  /**
   * S1e-2f: overpayments open for the owner's decision, then those he decided in the last 90
   * days, newest first: the owner's alone, from the database.
   */
  overpayments?: readonly Overpayment[];
}
