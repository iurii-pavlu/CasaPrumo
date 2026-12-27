/**
 * Quote calculator of the screen (docs/BACKEND.md §4.2) and margin estimate (§4.5).
 * The money comes from the shared quote engine (`src/lib/quote-engine.ts`),
 * the same code the server prices quotes with (B-15); this file adapts the
 * screen's price list (`PriceList`: the demo one, or the database's) and
 * settings to it.
 */
import { marginInContext, type MarginBreakdown, type MarginContext } from "@/lib/margin-engine";
import { sumCents, wholePercent } from "@/lib/money";
import {
  computeQuote,
  suggestUpsells as engineUpsells,
  unitPriceCents as engineUnitPrice,
  type QuoteChannel,
  type QuotePriceStep,
} from "@/lib/quote-engine";
import { pricingSettings, type PriceStepId, type PricingSettings, type Service } from "@/demo/pricing";
import type { QuoteItem, QuoteModifiers } from "@/demo/quotes";
import type { Channel } from "@/demo/types";
import { demoPriceList, type PriceList } from "./price-list";

export interface QuoteInput {
  channel: Channel;
  priceStep: PriceStepId;
  items: readonly QuoteItem[];
  modifiers: QuoteModifiers;
  travelFeeCents: number;
}

export interface QuoteLine {
  item: QuoteItem;
  service: Service;
  unitPriceCents: number;
  sumCents: number;
}

export interface QuoteTotals {
  lines: QuoteLine[];
  itemsSubtotalCents: number;
  highCeilingCents: number;
  porcelainCents: number;
  urgentCents: number;
  modifiersCents: number;
  minimumTopUpCents: number;
  travelFeeCents: number;
  totalCents: number;
  targetOk: boolean;
  /** How much is missing to the target ticket; 0 when the target is met. */
  gapToTargetCents: number;
}

type Settings = PricingSettings;

/**
 * The step as the engine's step; the B2B step prices at the B2B prices. A step
 * not in force in the list prices at the list price (the screen never offers one).
 */
function engineStep(step: PriceStepId, list: PriceList): QuotePriceStep {
  return step === "b2b"
    ? { code: "b2b", multiplierBp: 10_000 }
    : { code: step, multiplierBp: list.steps[step] ?? 10_000 };
}

/** Phase A prices a quote on the B2B step at B2B prices whatever the client's channel. */
function engineChannel(channel: Channel, step: PriceStepId): QuoteChannel {
  return channel === "B2B" || step === "b2b" ? "B2B" : "B2C";
}

function engineInput(input: QuoteInput, list: PriceList) {
  return {
    channel: engineChannel(input.channel, input.priceStep),
    step: engineStep(input.priceStep, list),
    items: input.items,
    // The stepper never goes below 0; the engine refuses a negative count.
    modifiers: { ...input.modifiers, porcelainPoints: Math.max(0, input.modifiers.porcelainPoints) },
    travelFeeCents: input.travelFeeCents,
  };
}

export function unitPriceCents(
  service: Service,
  channel: Channel,
  step: PriceStepId,
  list: PriceList = demoPriceList,
): number {
  return engineUnitPrice(service, engineChannel(channel, step), engineStep(step, list));
}

export function calculateQuote(
  input: QuoteInput,
  settings: Settings = pricingSettings,
  list: PriceList = demoPriceList,
): QuoteTotals {
  return computeQuote(engineInput(input, list), list.services, settings);
}

export interface MarginInput {
  totals: QuoteTotals;
  /** The demo's travel cost and ad cost; with a `context` the context's own apply. */
  travelCostCents: number;
  adCostCents: number;
  /** The order's margin context from the database (B-19, owner only); absent in the demo. */
  context?: MarginContext;
}

export type MarginEstimate = MarginBreakdown & {
  /** Whole percent for the screen. */
  marginPercent: number;
};

/** The demo's context: no installer yet (the default share), the settings' tax, nothing used from stock. */
export function demoMarginContext(
  settings: Settings,
  travelCostCents: number,
  adCostCents: number,
): MarginContext {
  return {
    installers: [],
    consumablesActualCents: null,
    travelCostCents,
    adCostCents,
    rules: { defaultInstallerShareBp: settings.installerShareBp, taxBp: settings.taxBp },
  };
}

/** Services' consumables estimate of the quote's lines, `services.consumables_est_cents` × qty. */
export function consumablesEstimateCents(totals: QuoteTotals): number {
  return sumCents(totals.lines.map((l) => l.service.consumablesCents * l.item.qty));
}

/**
 * margin = revenue − installer pay − consumables − travel − ad cost − tax estimate,
 * by the shared engine (`src/lib/margin-engine.ts`) the server uses too (B-19).
 */
export function estimateMargin(input: MarginInput, settings: Settings = pricingSettings): MarginEstimate {
  const context = input.context ?? demoMarginContext(settings, input.travelCostCents, input.adCostCents);
  const margin = marginInContext(context, input.totals.totalCents, consumablesEstimateCents(input.totals));
  return { ...margin, marginPercent: wholePercent(margin.marginCents, margin.revenueCents) };
}

/**
 * The margin, or null when the engine refuses its inputs (a total above the
 * cap, a share out of range): the screen then says the margin is not
 * available instead of failing (B-19b).
 */
export function tryEstimateMargin(
  input: MarginInput,
  settings: Settings = pricingSettings,
): MarginEstimate | null {
  try {
    return estimateMargin(input, settings);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export interface Upsell {
  service: Service;
  /** Items after picking the chip: the service added, or the combo instead of the items. */
  items: QuoteItem[];
  /** Price of the added service or combo at the current step. */
  priceCents: number;
  totalAfterCents: number;
}

/**
 * Services and combos that close the gap to the target ticket without a
 * discount: the cheapest single add-on that reaches the target, then combos.
 */
export function suggestUpsells(
  input: QuoteInput,
  settings: Settings = pricingSettings,
  list: PriceList = demoPriceList,
): Upsell[] {
  // Engine items are QuoteItems or plain { serviceId, qty }, which is a QuoteItem too.
  // The current items may name a service no longer offered; it is never suggested.
  const priced = list.services.map((s) => (s.inactive ? { ...s, upsell: false } : s));
  return engineUpsells(engineInput(input, list), priced, settings) as Upsell[];
}
