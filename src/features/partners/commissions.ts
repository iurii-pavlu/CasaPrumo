/**
 * Partner commissions on the partner card (B-42b; the server rules are
 * `src/server/partners/commissions.ts`, B-42a). Pure: the card's lists and
 * totals, the demo's commissions and the demo's payout, so both modes behave
 * the same. Money in integer centavos, rates in basis points.
 */
import type { Partner } from "@/demo/partners";
import type { Order } from "@/demo/types";
import { percentOf, sumCents } from "@/lib/money";

export const commissionMethods = ["pix", "transfer", "cash", "card"] as const;
export type CommissionMethod = (typeof commissionMethods)[number];

export interface PartnerCommission {
  id: string;
  partnerId: string;
  /** "#0142". */
  orderNumber: string;
  baseCents: number;
  rateBp: number;
  amountCents: number;
  status: "accrued" | "paid" | "cancelled";
  /** São Paulo day of the payout (its ledger expense), when paid. */
  paidOn: string | null;
  method: CommissionMethod | null;
  /** The payout that paid it (its ledger expense), when paid: one payout may pay several. */
  payoutId: string | null;
  /**
   * The order's accrual, the owner's correction on it (plus or minus, B-42d),
   * or a top-up when more of the order's money arrived later (B-42e).
   */
  kind: "accrual" | "correction" | "top_up";
  /** The owner's reason, for a correction. */
  reason: string | null;
}

export interface CommissionTotals {
  accruedCents: number;
  paidCents: number;
  accrued: number;
}

/** A partner's commissions, newest order first. */
export function commissionsOf(list: readonly PartnerCommission[], partnerId: string): PartnerCommission[] {
  return list
    .filter((c) => c.partnerId === partnerId)
    .sort((a, b) => b.orderNumber.localeCompare(a.orderNumber));
}

export function commissionTotals(list: readonly PartnerCommission[]): CommissionTotals {
  const accrued = list.filter((c) => c.status === "accrued");
  return {
    accruedCents: sumCents(accrued.map((c) => c.amountCents)),
    paidCents: sumCents(list.filter((c) => c.status === "paid").map((c) => c.amountCents)),
    accrued: accrued.length,
  };
}

/** Total of the chosen accrued commissions: what the screen shows and the server checks. */
export function selectedTotal(list: readonly PartnerCommission[], ids: ReadonlySet<string>): number {
  return sumCents(list.filter((c) => c.status === "accrued" && ids.has(c.id)).map((c) => c.amountCents));
}

/**
 * The demo's commissions: every paid order of a client brought by an active
 * partner with terms agreed on or before its payment day, at the partner's
 * rate, as the server accrues them (B-42a). None is paid yet.
 */
export function demoCommissions(
  partners: readonly Partner[],
  orders: readonly Order[],
  clientPartner: Readonly<Record<string, string>>,
): PartnerCommission[] {
  const byId = new Map(partners.map((p) => [p.id, p]));
  return orders.flatMap((o) => {
    const partner = byId.get(clientPartner[o.clientId] ?? "");
    if (!partner || partner.status !== "active" || !partner.contract) return [];
    if (o.status !== "paid" || o.amountCents === null || !o.paidAt) return [];
    const rateBp = partner.contract.commissionBp;
    if (partner.contract.since > o.paidAt || rateBp === null || rateBp <= 0) return [];
    return [
      {
        id: `pc-${o.number.slice(1)}`,
        partnerId: partner.id,
        orderNumber: o.number,
        baseCents: o.amountCents,
        rateBp,
        amountCents: percentOf(o.amountCents, rateBp),
        status: "accrued" as const,
        paidOn: null,
        method: null,
        payoutId: null,
        kind: "accrual" as const,
        reason: null,
      },
    ];
  });
}

/** The demo's payout: the chosen accrued commissions become paid on `paidOn`. */
export function payLocally(
  list: readonly PartnerCommission[],
  ids: ReadonlySet<string>,
  method: CommissionMethod,
  paidOn: string,
): PartnerCommission[] {
  const payoutId = `demo-payout-${[...ids].sort().join("-")}`;
  return list.map((c) =>
    c.status === "accrued" && ids.has(c.id) ? { ...c, status: "paid", method, paidOn, payoutId } : c,
  );
}

/** The commissions one payout paid (the undo dialog names every order of it). */
export function payoutOf(list: readonly PartnerCommission[], payoutId: string): PartnerCommission[] {
  return list
    .filter((c) => c.status === "paid" && c.payoutId === payoutId)
    .sort((a, b) => a.orderNumber.localeCompare(b.orderNumber));
}

/** The demo's undo of a payout: every commission it paid is due again (B-42a `undoPartnerPayout`). */
export function undoLocally(list: readonly PartnerCommission[], payoutId: string): PartnerCommission[] {
  return list.map((c) =>
    c.status === "paid" && c.payoutId === payoutId
      ? { ...c, status: "accrued", method: null, paidOn: null, payoutId: null }
      : c,
  );
}

/** At most this many commissions in one payout (the server's limit, B-42a). */
export const MAX_PER_PAYOUT = 200;

/** The accrued commissions picked when the card opens: all of them, up to the payout limit. */
export function preselected(list: readonly PartnerCommission[]): Set<string> {
  return new Set(
    list
      .filter((c) => c.status === "accrued")
      .slice(0, MAX_PER_PAYOUT)
      .map((c) => c.id),
  );
}

export function cancelLocally(list: readonly PartnerCommission[], id: string): PartnerCommission[] {
  return list.map((c) => (c.id === id && c.status === "accrued" ? { ...c, status: "cancelled" } : c));
}

/**
 * The order's commission still counting (its accrual, corrections and top-ups
 * that are not cancelled): a correction may not take it below zero (the
 * server's rule).
 */
export function orderTotal(list: readonly PartnerCommission[], orderNumber: string): number {
  return sumCents(
    list.filter((c) => c.orderNumber === orderNumber && c.status !== "cancelled").map((c) => c.amountCents),
  );
}

/** The demo's correction: a row of its own on the accrual's order, accrued. */
export function correctLocally(
  list: readonly PartnerCommission[],
  accrual: PartnerCommission,
  amountCents: number,
  reason: string,
  id: string,
): PartnerCommission[] {
  return [
    ...list,
    {
      ...accrual,
      id,
      amountCents,
      status: "accrued",
      paidOn: null,
      method: null,
      payoutId: null,
      kind: "correction",
      reason: reason.replace(/\s+/g, " ").trim(),
    },
  ];
}
