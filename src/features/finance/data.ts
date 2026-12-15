/**
 * What the Finance screen reads (B-06b): one bundle the server loads from a
 * repository (`src/server/repositories`), the demo set or the database, and
 * hands to the screen. The shapes are the Phase A view models, so the tabs
 * did not change when the data moved to PostgreSQL. Settings (tax rule,
 * opening cash, periods) stay where they are until B-06c moves Settings.
 */
import type { AccountantPackage, LedgerEntry, PayModel, Payout, UnmatchedPix } from "@/demo/finance";
import type { Client, Order, Person } from "@/demo/types";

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
}
