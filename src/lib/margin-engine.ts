/**
 * Margin of an order (docs/BACKEND.md §4.5, B-19):
 *
 *   margin = revenue − installer pay − consumables − travel cost − ad cost − tax estimate
 *
 * One pure function shared by the quote screen (the owner's live estimate) and
 * the server (the snapshot on close and the nightly recompute, B-19b), so the
 * two can never disagree. Money in integer centavos, shares in basis points
 * (10000 bp = 100%), rounding half away from zero to the centavo
 * (`src/lib/money.ts`); each component is rounded once, then subtracted.
 *
 * Installer pay by pay model (`pay_models`, BACKEND §2), for each installer
 * on the order, times their share of the order (`order_installers.share_bp`):
 * - `pct_of_job`: revenue × the model's `share_bp`;
 * - `fixed_plus_bonus`: the per-order bonus, counted as earned (the cautious
 *   reading: the margin is never shown higher than it may be);
 * - `fixed`: nothing per order (a monthly salary is not a cost of one order);
 * - no pay model in force, or no installer yet (a quote): revenue × the
 *   default share of the setting `margin.rules`.
 * Consumables: what the order's jobs took from stock when anything was
 * recorded, otherwise the services' estimates. Ad cost: the CAC of the lead's
 * channel for the month, unknown (counted as R$ 0 and marked) until ad spend
 * is tracked (Phase C, C1). Travel: the city's tariff (`quote.travel_by_city`);
 * a city with none is counted as R$ 0 and marked `missing`, so the screen and
 * the snapshot say the margin leaves the road out instead of showing R$ 0. Tax: revenue × `taxBp` of `margin.rules`, an
 * estimate until the regime table (`tax_rules`, Phase D).
 */
import type { FuelCost } from "./fuel";
import { roundCents, sumCents } from "./money";

export type PayModelTerms =
  | { type: "pct_of_job"; shareBp: number }
  | { type: "fixed_plus_bonus"; bonusPerOrderCents: number }
  | { type: "fixed" };

export interface MarginInstaller {
  /** This installer's share of the order, `order_installers.share_bp`. */
  orderShareBp: number;
  /** The pay model in force; null when the person has none. */
  terms: PayModelTerms | null;
}

/** The setting `margin.rules`. */
export interface MarginRules {
  /** Installer pay when no pay model is known (a quote before installers are set). */
  defaultInstallerShareBp: number;
  /** Tax estimate on revenue. */
  taxBp: number;
}

export interface MarginInput {
  revenueCents: number;
  /** Installers on the order; empty before any is set. */
  installers: readonly MarginInstaller[];
  /** Stock used by the order's jobs (`actual`) or the services' estimates. */
  consumables: { source: "actual" | "estimate"; cents: number };
  /** Travel cost: the fuel by distance, else the city's tariff; null when the city has no tariff. */
  travelCostCents: number | null;
  /** Where the travel cost came from (B-49); the city tariff when not given. */
  travelSource?: TravelSource;
  /** CAC of the lead's channel for the month; null while ad spend is not tracked. */
  adCostCents: number | null;
  rules: MarginRules;
}

/** `distance`: fuel by the order's distance and car (B-49); `city_tariff`: the city's estimate. */
export type TravelSource = "distance" | "city_tariff";

export type InstallerSource = "default_share" | "pay_model";

export interface MarginBreakdown {
  revenueCents: number;
  installerCents: number;
  consumablesCents: number;
  travelCostCents: number;
  adCostCents: number;
  taxCents: number;
  marginCents: number;
  /** Margin as a share of revenue, bp; 0 when the revenue is 0. */
  marginBp: number;
  sources: {
    /** `pay_model` when every installer's pay came from a pay model. */
    installer: InstallerSource;
    consumables: "actual" | "estimate";
    /** `none` while ad spend is not tracked: the ad cost is counted as 0. */
    adCost: "cac" | "none";
    /**
     * `distance` when the fuel was priced by the order's distance and car (B-49); `city_tariff`
     * when the city's tariff stood in, an estimate; `missing` when the city has no tariff either:
     * the travel cost is counted as 0.
     */
    travel: TravelSource | "missing";
  };
  /** The single installer share shown on the screen ("40%"), null when pay is not one share. */
  installerShareBp: number | null;
}

export const MARGIN_LIMITS = {
  /** Same cap as a quote's total (src/lib/quote-engine.ts). */
  maxRevenueCents: 100_000_000,
} as const;

const BP = BigInt(10_000);
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);

/**
 * cents × a × b / 10000² rounded half away from zero, in BigInt so nothing
 * loses precision. Exported for the payout accrual (B-24), which must pay
 * exactly what the margin counts as installer pay.
 */
export function shareOfShare(cents: number, aBp: number, bBp: number): number {
  const numerator = BigInt(cents) * BigInt(aBp) * BigInt(bBp);
  const denominator = BP * BP;
  const sign = numerator < ZERO ? -ONE : ONE;
  const abs = numerator * sign;
  const rounded = (abs * TWO + denominator) / (denominator * TWO);
  return Number(rounded * sign);
}

function checkCents(name: string, value: number, max = Number.MAX_SAFE_INTEGER): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > max)
    throw new RangeError(`Margin input ${name} must be whole centavos from 0, got ${value}`);
}

function checkBp(name: string, value: number, min = 0): void {
  if (!Number.isInteger(value) || value < min || value > 10_000)
    throw new RangeError(`Margin input ${name} must be ${min}–10000 bp, got ${value}`);
}

function checkInput(input: MarginInput): void {
  checkCents("revenueCents", input.revenueCents, MARGIN_LIMITS.maxRevenueCents);
  checkCents("consumables", input.consumables.cents);
  if (input.travelCostCents !== null) checkCents("travelCostCents", input.travelCostCents);
  if (input.adCostCents !== null) checkCents("adCostCents", input.adCostCents);
  checkBp("defaultInstallerShareBp", input.rules.defaultInstallerShareBp);
  checkBp("taxBp", input.rules.taxBp);
  let shares = 0;
  for (const installer of input.installers) {
    checkBp("orderShareBp", installer.orderShareBp, 1);
    shares += installer.orderShareBp;
    const terms = installer.terms;
    if (terms?.type === "pct_of_job") checkBp("shareBp", terms.shareBp, 1);
    if (terms?.type === "fixed_plus_bonus") checkCents("bonusPerOrderCents", terms.bonusPerOrderCents);
  }
  // Same rule as the deferred trigger on `order_installers` (migration 0004).
  if (shares > 10_000) throw new RangeError(`Installer shares add up to ${shares} bp, more than 10000`);
}

function installerPay(input: MarginInput): {
  cents: number;
  source: InstallerSource;
  shareBp: number | null;
} {
  const { revenueCents, installers, rules } = input;
  if (installers.length === 0)
    return {
      cents: shareOfShare(revenueCents, rules.defaultInstallerShareBp, 10_000),
      source: "default_share",
      shareBp: rules.defaultInstallerShareBp,
    };
  let source: InstallerSource = "pay_model";
  const shares = new Set<number | null>();
  const parts = installers.map(({ orderShareBp, terms }) => {
    if (terms === null) {
      source = "default_share";
      shares.add(rules.defaultInstallerShareBp);
      return shareOfShare(revenueCents, rules.defaultInstallerShareBp, orderShareBp);
    }
    switch (terms.type) {
      case "pct_of_job":
        shares.add(terms.shareBp);
        return shareOfShare(revenueCents, terms.shareBp, orderShareBp);
      case "fixed_plus_bonus":
        shares.add(null);
        return shareOfShare(terms.bonusPerOrderCents, orderShareBp, 10_000);
      case "fixed":
        shares.add(null);
        return 0;
    }
  });
  const [only] = shares;
  return { cents: sumCents(parts), source, shareBp: shares.size === 1 ? (only ?? null) : null };
}

/** Margin as bp of revenue, half away from zero; 0 when the revenue is 0. */
function shareBpOf(part: number, total: number): number {
  if (total === 0) return 0;
  return roundCents((part * 10_000) / total);
}

export function computeMargin(input: MarginInput): MarginBreakdown {
  checkInput(input);
  const { revenueCents } = input;
  const installer = installerPay(input);
  const consumablesCents = input.consumables.cents;
  const adCostCents = input.adCostCents ?? 0;
  const travelCostCents = input.travelCostCents ?? 0;
  const taxCents = shareOfShare(revenueCents, input.rules.taxBp, 10_000);
  const marginCents =
    revenueCents - installer.cents - consumablesCents - travelCostCents - adCostCents - taxCents;
  return {
    revenueCents,
    installerCents: installer.cents,
    consumablesCents,
    travelCostCents,
    adCostCents,
    taxCents,
    marginCents,
    marginBp: shareBpOf(marginCents, revenueCents),
    sources: {
      installer: installer.source,
      consumables: input.consumables.source,
      adCost: input.adCostCents === null ? "none" : "cac",
      travel: input.travelCostCents === null ? "missing" : (input.travelSource ?? "city_tariff"),
    },
    installerShareBp: installer.shareBp,
  };
}

/**
 * What an order's margin is made of besides its revenue and the services'
 * consumables estimate, which follow the quote being edited (B-19). The
 * server reads it (`src/server/margin`); the quote screen recomputes the
 * margin live from it, for the owner only.
 */
export interface MarginContext {
  installers: MarginInstaller[];
  /** What the order's jobs took from stock, net of returns; null when nothing was recorded. */
  consumablesActualCents: number | null;
  /**
   * Travel cost: the fuel by distance when the order has one, a car and a litre price (B-49),
   * else the city's tariff (`quote.travel_by_city` → `costCents`); null when the city has none.
   */
  travelCostCents: number | null;
  /** Where `travelCostCents` came from; the city tariff when not given. */
  travelSource?: TravelSource;
  /** The fuel by distance, or why the trip could not be priced by it (B-49; the screen says which). */
  fuel?: FuelCost;
  /** CAC of the lead's channel for the month: null until ad spend is tracked (Phase C, C1). */
  adCostCents: number | null;
  rules: MarginRules;
}

/** The margin of a revenue in a context; recorded stock use wins over the estimate. */
export function marginInContext(
  context: MarginContext,
  revenueCents: number,
  consumablesEstimateCents: number,
): MarginBreakdown {
  return computeMargin({
    revenueCents,
    installers: context.installers,
    consumables:
      context.consumablesActualCents !== null
        ? { source: "actual", cents: context.consumablesActualCents }
        : { source: "estimate", cents: consumablesEstimateCents },
    travelCostCents: context.travelCostCents,
    ...(context.travelSource && { travelSource: context.travelSource }),
    adCostCents: context.adCostCents,
    rules: context.rules,
  });
}
