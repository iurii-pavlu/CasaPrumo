/**
 * Quote calculator of the screen (docs/BACKEND.md §4.2) and margin estimate (§4.5).
 * The money comes from the shared quote engine (`src/lib/quote-engine.ts`),
 * the same code the server prices quotes with (B-15); this file adapts the
 * Phase A demo price list and settings to it.
 */
import { percentOf, sumCents, wholePercent } from "@/lib/money";
import {
  computeQuote,
  suggestUpsells as engineUpsells,
  unitPriceCents as engineUnitPrice,
  type QuoteChannel,
  type QuotePriceStep,
} from "@/lib/quote-engine";
import {
  priceSteps,
  pricingSettings,
  services,
  type PriceStepId,
  type PricingSettings,
  type Service,
} from "@/demo/pricing";
import type { QuoteItem, QuoteModifiers } from "@/demo/quotes";
import type { Channel } from "@/demo/types";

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

/** The demo step as the engine's step; the B2B step prices at the B2B prices. */
function engineStep(step: PriceStepId): QuotePriceStep {
  return step === "b2b"
    ? { code: "b2b", multiplierBp: 10_000 }
    : { code: step, multiplierBp: priceSteps[step] };
}

/** Phase A prices a quote on the B2B step at B2B prices whatever the client's channel. */
function engineChannel(channel: Channel, step: PriceStepId): QuoteChannel {
  return channel === "B2B" || step === "b2b" ? "B2B" : "B2C";
}

function engineInput(input: QuoteInput) {
  return {
    channel: engineChannel(input.channel, input.priceStep),
    step: engineStep(input.priceStep),
    items: input.items,
    // The stepper never goes below 0; the engine refuses a negative count.
    modifiers: { ...input.modifiers, porcelainPoints: Math.max(0, input.modifiers.porcelainPoints) },
    travelFeeCents: input.travelFeeCents,
  };
}

export function unitPriceCents(service: Service, channel: Channel, step: PriceStepId): number {
  return engineUnitPrice(service, engineChannel(channel, step), engineStep(step));
}

export function calculateQuote(input: QuoteInput, settings: Settings = pricingSettings): QuoteTotals {
  return computeQuote(engineInput(input), services, settings);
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
export function suggestUpsells(input: QuoteInput, settings: Settings = pricingSettings): Upsell[] {
  // Engine items are QuoteItems or plain { serviceId, qty }, which is a QuoteItem too.
  return engineUpsells(engineInput(input), services, settings) as Upsell[];
}
