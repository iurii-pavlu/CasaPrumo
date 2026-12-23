/**
 * The price list editor of Settings → «Компания» (B-48b, BACKEND §2 `services`, §4.2): for each
 * service its base price, its B2B price, its consumables estimate (what the margin counts when no
 * stock movement is recorded, §4.5) and whether it is offered. Pure, so the form and the server
 * share it. Money is integer centavos.
 *
 * A change is sent with the values the form showed (`from`), so the server can refuse it when
 * someone changed the same service meanwhile, instead of overwriting their change.
 */
import { QUOTE_LIMITS } from "@/lib/quote-engine";
import type { PriceList } from "@/features/quote/price-list";
import { moneyField, parseMoneyField } from "./company-logic";

export interface PriceValues {
  basePriceCents: number;
  b2bPriceCents: number;
  consumablesCents: number;
  active: boolean;
}

export interface PriceRow extends PriceValues {
  code: string;
  combo: boolean;
}

export interface PriceChange {
  code: string;
  from: PriceValues;
  to: PriceValues;
}

export type PriceDraft = Record<string, { base: string; b2b: string; consumables: string; active: boolean }>;
export type PriceErrorKey = "amount" | "range";
/** Keyed `<code>.base`, `<code>.b2b`, `<code>.consumables`, or `list` for the whole list. */
export type PriceErrors = Record<string, PriceErrorKey | "lastService">;

export function priceRowsFrom(list: PriceList): PriceRow[] {
  return list.services.map((s) => ({
    code: s.id,
    combo: s.combo ?? false,
    basePriceCents: s.basePriceCents,
    b2bPriceCents: s.b2bPriceCents,
    consumablesCents: s.consumablesCents,
    active: !s.inactive,
  }));
}

export function priceDraftFrom(rows: readonly PriceRow[]): PriceDraft {
  return Object.fromEntries(
    rows.map((r) => [
      r.code,
      {
        base: moneyField(r.basePriceCents),
        b2b: moneyField(r.b2bPriceCents),
        consumables: moneyField(r.consumablesCents),
        active: r.active,
      },
    ]),
  );
}

/** A price is above zero; consumables may be zero; nothing above a quote's cap (R$ 1.000.000). */
export function validPriceValues(v: PriceValues): boolean {
  const amount = (cents: number, min: number) =>
    Number.isSafeInteger(cents) && cents >= min && cents <= QUOTE_LIMITS.maxAmountCents;
  return amount(v.basePriceCents, 1) && amount(v.b2bPriceCents, 1) && amount(v.consumablesCents, 0);
}

const same = (a: PriceValues, b: PriceValues) =>
  a.basePriceCents === b.basePriceCents &&
  a.b2bPriceCents === b.b2bPriceCents &&
  a.consumablesCents === b.consumablesCents &&
  a.active === b.active;

/** At least one single service (not a combo) must stay offered, or no quote can be made. */
export function keepsOneOffered(rows: readonly { combo: boolean; active: boolean }[]): boolean {
  return rows.some((r) => !r.combo && r.active);
}

export type PriceParse = { ok: true; changes: PriceChange[] } | { ok: false; errors: PriceErrors };

/** The form against the list it was opened with: the changed services only. */
export function parsePriceDraft(rows: readonly PriceRow[], draft: PriceDraft): PriceParse {
  const errors: PriceErrors = {};
  const changes: PriceChange[] = [];
  const after: { combo: boolean; active: boolean }[] = [];
  for (const row of rows) {
    const d = draft[row.code];
    const opened = priceDraftFrom([row])[row.code]!;
    // A row left as it was opened is not checked: a service stored with an amount out of range
    // must not stop the owner from saving the others.
    if (
      !d ||
      (d.base === opened.base &&
        d.b2b === opened.b2b &&
        d.consumables === opened.consumables &&
        d.active === opened.active)
    ) {
      after.push(row);
      continue;
    }
    const base = parseMoneyField(d.base, false);
    const b2b = parseMoneyField(d.b2b, false);
    const consumables = parseMoneyField(d.consumables, true);
    if (base === null) errors[`${row.code}.base`] = "amount";
    if (b2b === null) errors[`${row.code}.b2b`] = "amount";
    if (consumables === null) errors[`${row.code}.consumables`] = "amount";
    after.push({ combo: row.combo, active: d.active });
    if (base === null || b2b === null || consumables === null) continue;
    const to: PriceValues = {
      basePriceCents: base,
      b2bPriceCents: b2b,
      consumablesCents: consumables,
      active: d.active,
    };
    if (!validPriceValues(to)) {
      for (const [field, cents] of [
        ["base", base],
        ["b2b", b2b],
        ["consumables", consumables],
      ] as const)
        if (cents > QUOTE_LIMITS.maxAmountCents) errors[`${row.code}.${field}`] = "range";
      continue;
    }
    const from: PriceValues = {
      basePriceCents: row.basePriceCents,
      b2bPriceCents: row.b2bPriceCents,
      consumablesCents: row.consumablesCents,
      active: row.active,
    };
    if (!same(from, to)) changes.push({ code: row.code, from, to });
  }
  if (!keepsOneOffered(after)) errors.list = "lastService";
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, changes };
}

/** Each changed field of a change, for the journal and the toast. */
export function changedFields(c: PriceChange): ("base" | "b2b" | "consumables" | "active")[] {
  const out: ("base" | "b2b" | "consumables" | "active")[] = [];
  if (c.from.basePriceCents !== c.to.basePriceCents) out.push("base");
  if (c.from.b2bPriceCents !== c.to.b2bPriceCents) out.push("b2b");
  if (c.from.consumablesCents !== c.to.consumablesCents) out.push("consumables");
  if (c.from.active !== c.to.active) out.push("active");
  return out;
}
