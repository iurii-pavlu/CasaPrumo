/**
 * «Pix без заказа» (S-14, A-24b): Pix payments the webhook could not match to
 * an order (docs/BACKEND.md §4.4). The money is already income in the ledger,
 * so matching never adds income: it updates that same ledger entry (order,
 * city) and resolves the inbox row. Pure functions, reused by the Phase B
 * finance service; the permission check lives here, not only in the UI.
 */
import type { LedgerEntry, UnmatchedPix } from "@/demo/finance";
import type { Client, Order, OrderStatus, Role } from "@/demo/types";
import type { OrderPaymentState } from "@/features/orders/data";
import { sumCents } from "@/lib/money";
import { canEditFinance } from "@/lib/permissions";

/** Orders a payment can still be matched to: agreed or in progress, not paid or lost. */
const openStatuses: readonly OrderStatus[] = ["quote_sent", "visit_scheduled", "job_scheduled"];

export interface OrderBalance {
  order: Order;
  /** Income already linked to the order. */
  paidCents: number;
  /** Order amount minus what is paid. */
  remainingCents: number;
}

/** What is paid and still owed on an order, from the ledger income linked to it. */
export function orderBalance(order: Order, ledger: readonly LedgerEntry[]): OrderBalance {
  const paidCents = sumCents(
    ledger.filter((e) => e.type === "income" && e.orderNumber === order.number).map((e) => e.amountCents),
  );
  return { order, paidCents, remainingCents: (order.amountCents ?? 0) - paidCents };
}

export interface MatchCandidate extends OrderBalance {
  /** The client's first name starts with the payer's first initial. */
  initialMatches: boolean;
  /** The order's amount the balance is counted against. */
  totalCents: number;
  /** With the database: the order's id and what it still owes, as the server counted (B-25c). */
  server?: OrderPaymentState;
}

const initialOf = (payerMasked: string) => payerMasked.trim().charAt(0).toLocaleUpperCase("pt-BR");

function byInitialThenNumber(a: MatchCandidate, b: MatchCandidate): number {
  return Number(b.initialMatches) - Number(a.initialMatches) || a.order.number.localeCompare(b.order.number);
}

/**
 * Open orders that can take this payment (the amount fits in what is still
 * owed), those whose client matches the payer's initial first, then by
 * order number. A hint only: the owner always picks.
 */
export function matchCandidates(
  amountCents: number,
  payerMasked: string,
  orders: readonly Order[],
  clients: readonly Client[],
  ledger: readonly LedgerEntry[],
): MatchCandidate[] {
  const initial = initialOf(payerMasked);
  return orders
    .filter((o) => openStatuses.includes(o.status) && o.amountCents !== null)
    .map((o) => {
      const client = clients.find((c) => c.id === o.clientId);
      return {
        ...orderBalance(o, ledger),
        totalCents: o.amountCents ?? 0,
        initialMatches: initial !== "" && client?.firstName.charAt(0).toLocaleUpperCase("pt-BR") === initial,
      };
    })
    .filter((c) => c.remainingCents >= amountCents)
    .sort(byInitialThenNumber);
}

/**
 * With the database (B-25c): the orders the server says may take money
 * (accepted, not paid in full), with what each still owes counted from its
 * confirmed payments, where this Pix fits. Same order of the list as the demo.
 * The server checks the figure again when the owner confirms.
 */
export function serverMatchCandidates(
  amountCents: number,
  payerMasked: string,
  orders: readonly Order[],
  clients: readonly Client[],
  payments: Readonly<Record<string, OrderPaymentState>>,
): MatchCandidate[] {
  const initial = initialOf(payerMasked);
  return orders
    .flatMap((order): MatchCandidate[] => {
      const server = payments[order.number];
      if (!server || server.dueCents < amountCents) return [];
      const client = clients.find((c) => c.id === order.clientId);
      return [
        {
          order,
          paidCents: server.confirmedCents,
          remainingCents: server.dueCents,
          totalCents: server.finalCents,
          initialMatches:
            initial !== "" && client?.firstName.charAt(0).toLocaleUpperCase("pt-BR") === initial,
          server,
        },
      ];
    })
    .sort(byInitialThenNumber);
}

export interface MatchResult {
  /** The same ledger entry (same id), now linked to the order. */
  entry: LedgerEntry;
  /** The inbox row, resolved. */
  pix: UnmatchedPix;
  /** Order balance after the match. */
  balance: OrderBalance;
}

/**
 * Matches an unmatched Pix to an order. Owner only (`canEditFinance`). The
 * existing income entry gets the order number, city and a new description; its id, date, amount
 * and type stay, so totals, cash and P&L never count the money twice. Refused
 * when the row is already resolved, the order is not open, or the payment is
 * more than the order still owes (an overpayment needs a decision, not a click).
 */
export function matchUnmatchedPix(
  role: Role,
  pix: UnmatchedPix,
  order: Order,
  ledger: readonly LedgerEntry[],
  resolvedBy: string,
  resolvedAt: string,
  describe: (order: Order) => LedgerEntry["description"],
): MatchResult {
  if (!canEditFinance(role)) throw new Error(`Role ${role} cannot match payments`);
  if (pix.resolvedAt) throw new Error(`Payment ${pix.id} is already matched`);
  const entry = ledger.find((e) => e.id === pix.ledgerEntryId);
  if (!entry || entry.type !== "income") throw new Error(`Payment ${pix.id} has no income entry`);
  if (entry.orderNumber)
    throw new Error(`Ledger entry ${entry.id} is already linked to ${entry.orderNumber}`);
  if (!openStatuses.includes(order.status) || order.amountCents === null) {
    throw new Error(`Order ${order.number} is not open for payments`);
  }
  const before = orderBalance(order, ledger);
  if (entry.amountCents > before.remainingCents) {
    throw new Error(`Payment ${pix.id} is more than order ${order.number} still owes`);
  }
  const linked: LedgerEntry = {
    ...entry,
    orderNumber: order.number,
    cityId: order.cityId,
    description: describe(order),
  };
  return {
    entry: linked,
    pix: { ...pix, resolvedBy, resolvedAt },
    balance: {
      order,
      paidCents: before.paidCents + entry.amountCents,
      remainingCents: before.remainingCents - entry.amountCents,
    },
  };
}

/** Replaces entries by id: how the screen applies a match without adding rows. */
export function replaceEntries(
  ledger: readonly LedgerEntry[],
  updates: Readonly<Record<string, LedgerEntry>>,
): LedgerEntry[] {
  return ledger.map((e) => updates[e.id] ?? e);
}
