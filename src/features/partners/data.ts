/**
 * What Partners reads (B-06b): partners, which clients each brought, their
 * orders and the money received for them, loaded on the server from a
 * repository (the demo set or the database). The B2B price list on the card
 * stays on demo until B-06c moves Settings.
 */
import type { LedgerEntry } from "@/demo/finance";
import type { Partner } from "@/demo/partners";
import type { Client, Order } from "@/demo/types";
import type { PartnerCommission } from "./commissions";
import type { Overpayment } from "@/features/finance/data";

export interface PartnersData {
  partners: readonly Partner[];
  /** Partner of each client brought by one: client id → partner id (`clients.partner_id`). */
  clientPartner: Readonly<Record<string, string>>;
  orders: readonly Order[];
  clients: readonly Client[];
  /** Ledger income: money received for the partners' orders. */
  ledger: readonly LedgerEntry[];
  /** Target of the Goals key result on active partners; null without such a KR. */
  partnersTarget: number | null;
  /**
   * Partner commissions (B-42): the owner's and the accountant's to read
   * (row security gives anyone else none), so a manager's card shows none.
   */
  commissions: readonly PartnerCommission[];
  /**
   * S1e-2g: the partners' overpayments (open, then decided in the last 90 days): the owner's alone,
   * from the database.
   */
  overpayments?: readonly Overpayment[];
  /** True when partners, terms and commissions are saved on the server (B-42b). */
  onServer: boolean;
  /** São Paulo today (the demo's own calendar day in the demo): the latest payout or terms day. */
  today: string;
}
