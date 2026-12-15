/**
 * Quote calculator of the screen (docs/BACKEND.md §4.2) and margin estimate (§4.5).
 * The money comes from the shared quote engine (`src/lib/quote-engine.ts`),
 * the same code the server prices quotes with (B-15); this file adapts the
 * screen's price list (`PriceList`: the demo one, or the database's) and
 * settings to it.
 */
import { percentOf, sumCents, wholePercent } from "@/lib/money";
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
  travelCostCents: number;
  adCostCents: number;
}

export interface MarginEstimate {
  revenueCents: number;
  installerCents: number;
  consumablesCents: number;
  travelCostCents: number;
  adCostCents: number;
  taxCents: number;
  marginCents: number;
  marginPercent: number;
}

/** margin = revenue − installer pay − consumables − travel − ad cost − tax estimate. */
export function estimateMargin(input: MarginInput, settings: Settings = pricingSettings): MarginEstimate {
  const revenueCents = input.totals.totalCents;
  const installerCents = percentOf(revenueCents, settings.installerShareBp);
  const consumablesCents = sumCents(input.totals.lines.map((l) => l.service.consumablesCents * l.item.qty));
  const taxCents = percentOf(revenueCents, settings.taxBp);
  const marginCents =
    revenueCents - installerCents - consumablesCents - input.travelCostCents - input.adCostCents - taxCents;
  return {
    revenueCents,
    installerCents,
    consumablesCents,
    travelCostCents: input.travelCostCents,
    adCostCents: input.adCostCents,
    taxCents,
    marginCents,
    marginPercent: wholePercent(marginCents, revenueCents),
  };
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
