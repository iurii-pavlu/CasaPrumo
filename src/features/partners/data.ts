/**
 * What Partners reads (B-06b): partners, which clients each brought, their
 * orders and the money received for them, loaded on the server from a
 * repository (the demo set or the database). The B2B price list on the card
 * stays on demo until B-06c moves Settings.
 */
import type { LedgerEntry } from "@/demo/finance";
import type { Partner } from "@/demo/partners";
import type { Client, Order } from "@/demo/types";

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
}
