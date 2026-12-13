/**
 * Pure rules of Partners (S-19, A-30): per-partner orders and revenue, the
 * Goals key result, and adding a partner. Kept apart from the UI for unit
 * tests and the Phase B partners service (docs/BACKEND.md §2 `partners`).
 */
import type { LedgerEntry } from "@/demo/finance";
import type { Partner, PartnerStatus, PartnerType } from "@/demo/partners";
import type { CityId, Order, Role } from "@/demo/types";
import { canAccess, canEditPartnerTerms } from "@/lib/permissions";
import { sumCents } from "@/lib/money";
import { maskPhone, normalisePhone } from "@/features/orders/new-lead";

export interface PartnerRow {
  partner: Partner;
  /** Orders of the partner's clients, lost ones left out, newest number first. */
  orders: Order[];
  /**
   * Money received for those orders: income entries of the ledger, so the sum
   * of all rows equals the Finance income of the "B2B partners" channel.
   */
  revenueCents: number;
}

/** Orders and received money per partner (`clients.partner_id` → orders → ledger income). */
export function partnerRows(
  list: readonly Partner[],
  orders: readonly Order[],
  ledger: readonly LedgerEntry[],
  clientPartner: Readonly<Record<string, string>>,
): PartnerRow[] {
  return list.map((partner) => {
    const own = orders
      .filter((o) => clientPartner[o.clientId] === partner.id && o.status !== "lost")
      .sort((a, b) => b.number.localeCompare(a.number));
    const numbers = new Set(own.map((o) => o.number));
    const revenueCents = sumCents(
      ledger
        .filter((e) => e.type === "income" && e.orderNumber !== undefined && numbers.has(e.orderNumber))
        .map((e) => e.amountCents),
    );
    return { partner, orders: own, revenueCents };
  });
}

/** Rows of the selected city tab; "all" keeps every partner. */
export function rowsInCity(rows: readonly PartnerRow[], city: CityId | "all"): PartnerRow[] {
  return rows.filter((r) => city === "all" || r.partner.cityId === city);
}

export function rowTotals(rows: readonly PartnerRow[]): { orders: number; revenueCents: number } {
  return {
    orders: rows.reduce((n, r) => n + r.orders.length, 0),
    revenueCents: sumCents(rows.map((r) => r.revenueCents)),
  };
}

/**
 * Goals key result "Партнёры: дизайнеры и салоны": partners with agreed terms
 * that are active, counted across all cities (the OKR is company-wide).
 */
export function activePartnerCount(list: readonly Partner[]): number {
  return list.filter((p) => p.status === "active").length;
}

/**
 * "10%", "7,5%": commission in basis points as a percent; "—" without terms.
 * Whole and fraction parts come from integer math (docs/BACKEND.md §1: no
 * floats with rates); only the decimal separator follows the locale.
 */
export function commissionText(bp: number | null | undefined, locale: string): string {
  if (bp === null || bp === undefined) return "—";
  const whole = Math.trunc(bp / 100);
  const rest = bp % 100;
  if (rest === 0) return `${whole}%`;
  const sep = (1.5).toLocaleString(locale).charAt(1);
  const fraction = String(rest).padStart(2, "0").replace(/0$/, "");
  return `${whole}${sep}${fraction}%`;
}

export interface NewPartnerForm {
  name: string;
  type: PartnerType;
  cityId: CityId;
  contactName: string;
  phone: string;
  /** Commission percent as typed, "10" or "7,5"; empty = no terms yet. Owner only. */
  commission: string;
  note: string;
}

export type NewPartnerError = "name" | "contactName" | "phone" | "commission";

/** Commission input → basis points; null when empty; NaN when not a 0–50% number. */
export function parseCommission(input: string): number | null {
  const text = input.replace("%", "").replace(",", ".").trim();
  if (!text) return null;
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return Number.NaN;
  // Integer math only: "7.5" → 7 * 100 + 50, never 7.5 * 100.
  const bp = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return bp > 5_000 ? Number.NaN : bp;
}

/** Fields that stop saving. */
export function validatePartner(form: NewPartnerForm): NewPartnerError[] {
  const errors: NewPartnerError[] = [];
  if (!form.name.trim()) errors.push("name");
  if (!form.contactName.trim()) errors.push("contactName");
  if (!normalisePhone(form.phone)) errors.push("phone");
  if (Number.isNaN(parseCommission(form.commission))) errors.push("commission");
  return errors;
}

/** Slug id from the name, unique among the existing partners. */
export function partnerId(name: string, existing: readonly Pick<Partner, "id">[]): string {
  const base =
    name
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "partner";
  const taken = new Set(existing.map((p) => p.id));
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

/**
 * "+ Партнёр": a new partner enters as a prospect. Owner and manager may add
 * (Partners row of the role matrix); contract terms come only from the owner
 * (`canEditPartnerTerms`). The checks live here, not only in the screen.
 */
export function addPartner(
  role: Role,
  form: NewPartnerForm,
  existing: readonly Partner[],
  today: string,
): Partner {
  if (!canAccess(role, "partners")) throw new Error(`Role ${role} cannot add partners`);
  const commissionBp = parseCommission(form.commission);
  if (commissionBp !== null && !canEditPartnerTerms(role)) {
    throw new Error(`Role ${role} cannot set partner terms`);
  }
  if (validatePartner(form).length) throw new Error("addPartner needs a valid form");
  const e164 = normalisePhone(form.phone) as string;
  const note = form.note.trim();
  const status: PartnerStatus = "prospect";
  return {
    id: partnerId(form.name, existing),
    name: form.name.trim(),
    type: form.type,
    status,
    cityId: form.cityId,
    contactName: form.contactName.trim(),
    phoneMasked: maskPhone(e164),
    contract:
      commissionBp === null
        ? null
        : { since: today, commissionBp, b2bPrices: true, note: { ru: "", "pt-BR": "" } },
    note: { ru: note, "pt-BR": note },
  };
}
