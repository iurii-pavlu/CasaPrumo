/**
 * Quote calculator (docs/BACKEND.md §4.2) and margin estimate (§4.5).
 * Pure functions over integer centavos; Phase B reuses them on the server (B-15).
 *
 * Order of application:
 * 1. unit price = B2B price for B2B clients, else base price × weekly price step;
 * 2. items subtotal = Σ unit price × qty;
 * 3. modifiers: high ceiling and urgent are percentages of the items subtotal,
 *    porcelain is a flat amount per drilling point;
 * 4. travel fee is added last and is never scaled by modifiers.
 */
import { applyMultiplier, percentOf, sumCents, wholePercent } from "@/lib/money";
import {
  findService,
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
  travelFeeCents: number;
  totalCents: number;
  /** How much is missing to the target ticket; 0 when the target is met. */
  gapToTargetCents: number;
}

type Settings = PricingSettings;

export function unitPriceCents(service: Service, channel: Channel, step: PriceStepId): number {
  if (channel === "B2B" || step === "b2b") return service.b2bPriceCents;
  return applyMultiplier(service.basePriceCents, priceSteps[step]);
}

export function calculateQuote(input: QuoteInput, settings: Settings = pricingSettings): QuoteTotals {
  const lines = input.items.map((item) => {
    if (!Number.isInteger(item.qty) || item.qty < 1) throw new Error(`Quantity must be ≥ 1, got ${item.qty}`);
    const service = findService(item.serviceId);
    if (!service) throw new Error(`Unknown service: ${item.serviceId}`);
    const unit = unitPriceCents(service, input.channel, input.priceStep);
    return { item, service, unitPriceCents: unit, sumCents: unit * item.qty };
  });
  const itemsSubtotalCents = sumCents(lines.map((l) => l.sumCents));
  const m = input.modifiers;
  const highCeilingCents = m.highCeiling ? percentOf(itemsSubtotalCents, settings.highCeilingBp) : 0;
  const porcelainCents = Math.max(0, m.porcelainPoints) * settings.porcelainPerPointCents;
  const urgentCents = m.urgent ? percentOf(itemsSubtotalCents, settings.urgentBp) : 0;
  const totalCents = sumCents([
    itemsSubtotalCents,
    highCeilingCents,
    porcelainCents,
    urgentCents,
    input.travelFeeCents,
  ]);
  return {
    lines,
    itemsSubtotalCents,
    highCeilingCents,
    porcelainCents,
    urgentCents,
    travelFeeCents: input.travelFeeCents,
    totalCents,
    gapToTargetCents: Math.max(0, settings.targetTicketCents - totalCents),
  };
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
  const current = calculateQuote(input, settings);
  if (current.gapToTargetCents === 0 || input.items.length === 0) return [];
  const taken = new Set(input.items.map((i) => i.serviceId));
  const options = services
    .filter((s) => s.upsell && !taken.has(s.id))
    .map((service) => {
      const items = service.combo
        ? [{ serviceId: service.id, qty: 1 }]
        : [...input.items, { serviceId: service.id, qty: 1 }];
      const totalAfterCents = calculateQuote({ ...input, items }, settings).totalCents;
      return {
        service,
        items,
        priceCents: unitPriceCents(service, input.channel, input.priceStep),
        totalAfterCents,
      };
    })
    .filter((u) => u.totalAfterCents >= settings.targetTicketCents);
  const addOns = options.filter((u) => !u.service.combo).sort((a, b) => a.priceCents - b.priceCents);
  const combos = options.filter((u) => u.service.combo);
  return [...addOns.slice(0, 1), ...combos];
}
