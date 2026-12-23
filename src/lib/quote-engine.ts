/**
 * Quote engine (docs/BACKEND.md §4.2, B-15): the one place where a quote's
 * money is computed. Pure functions over integer centavos (invariant 1), used
 * by the server (src/server/quotes) and by the quote screen's preview
 * (src/features/quote/calc.ts), so both always give the same total.
 *
 * Order of application:
 * 1. unit price = B2B price for B2B clients (or the B2B step), else the base
 *    price × the price step's multiplier, rounded to whole centavos once per unit;
 * 2. line = unit price × quantity; items subtotal = Σ lines;
 * 3. modifiers: high ceiling and urgent are percentages of the items subtotal
 *    (they add up, they do not compound), each rounded on its own; porcelain
 *    is a flat amount per drilling point. High ceiling and porcelain are about
 *    installing indoors, so washing lines are left out of them (B-50);
 * 4. a quote with washing whose lines and modifiers come to less than the
 *    minimum order is topped up to it, as an amount of its own (B-50);
 * 5. the travel fee is added last and is never scaled by modifiers.
 * Rounding: half away from zero to whole centavos (`src/lib/money.ts`).
 * There are no discounts: below the target ticket the engine suggests
 * upsells that close the gap (BACKEND §4.2).
 */
import { applyMultiplier, percentOf, sumCents } from "@/lib/money";

export type QuoteChannel = "B2C" | "B2B";

/** Code of the B2B price step: B2B prices apply at 10000 bp (`price_steps`, ADR 0005). */
export const B2B_STEP = "b2b";

/** Upper bounds that keep every amount far inside safe integers and catch typos. */
export const QUOTE_LIMITS = {
  maxQty: 999,
  maxItems: 50,
  maxPorcelainPoints: 200,
  maxMultiplierBp: 100_000,
  /** R$ 1.000.000 per unit, fee, items subtotal or quote total. */
  maxAmountCents: 100_000_000,
} as const;

/** A service of the price list, as the engine needs it (`services`, BACKEND §2). */
export interface PricedService {
  id: string;
  basePriceCents: number;
  b2bPriceCents: number;
  /** Offered when the total is below the target ticket. */
  upsell?: boolean;
  /** A combo replaces the current items when picked. */
  combo?: boolean;
  /** `services.work = washing`: no high ceiling or porcelain, and the minimum order applies. */
  washing?: boolean;
}

/** `price_steps.code` and `multiplier_bp`: 10000 = list price, 12000 = +20%. */
export interface QuotePriceStep {
  code: string;
  multiplierBp: number;
}

export interface QuoteModifiers {
  highCeiling: boolean;
  porcelainPoints: number;
  urgent: boolean;
}

export const noModifiers: QuoteModifiers = { highCeiling: false, porcelainPoints: 0, urgent: false };

/** Settings the quote reads (BACKEND §4.2; Settings → Компания). */
export interface QuoteRules {
  /** Target average ticket (OKR 1); below it the quote warns and suggests upsells. */
  targetTicketCents: number;
  highCeilingBp: number;
  porcelainPerPointCents: number;
  urgentBp: number;
  /** Smallest order with washing in it, before the travel fee; 0 turns it off (B-50). */
  washingMinimumCents: number;
}

export interface QuoteEngineItem {
  serviceId: string;
  qty: number;
}

export interface QuoteEngineInput<I extends QuoteEngineItem = QuoteEngineItem> {
  channel: QuoteChannel;
  step: QuotePriceStep;
  items: readonly I[];
  modifiers: QuoteModifiers;
  travelFeeCents: number;
}

export interface QuoteLine<S extends PricedService, I extends QuoteEngineItem = QuoteEngineItem> {
  item: I;
  service: S;
  unitPriceCents: number;
  sumCents: number;
}

export interface QuoteResult<S extends PricedService, I extends QuoteEngineItem = QuoteEngineItem> {
  lines: QuoteLine<S, I>[];
  itemsSubtotalCents: number;
  highCeilingCents: number;
  porcelainCents: number;
  urgentCents: number;
  /** high ceiling + porcelain + urgent (`quotes.modifiers_cents`). */
  modifiersCents: number;
  /** What brings an order with washing up to its minimum (`quotes.minimum_top_up_cents`); 0 otherwise. */
  minimumTopUpCents: number;
  travelFeeCents: number;
  /** subtotal + modifiers + minimum top-up + travel fee (`quotes.total_cents`, checked by the database). */
  totalCents: number;
  /** Total at or above the target ticket (`quotes.target_ok`). */
  targetOk: boolean;
  /** How much is missing to the target ticket; 0 when the target is met. */
  gapToTargetCents: number;
}

export type QuoteEngineErrorCode =
  | "INVALID_QUANTITY"
  | "TOO_MANY_ITEMS"
  | "UNKNOWN_SERVICE"
  | "INVALID_MODIFIERS"
  | "INVALID_AMOUNT"
  | "QUOTE_TOO_LARGE"
  | "INVALID_PRICE_STEP"
  | "B2B_STEP_FOR_B2C";

export class QuoteEngineError extends Error {
  readonly code: QuoteEngineErrorCode;
  // No parameter properties: plain Node (seed, worker) strips types but does not transform them.
  constructor(code: QuoteEngineErrorCode, message: string) {
    super(message);
    this.name = "QuoteEngineError";
    this.code = code;
  }
}

function checkAmount(cents: number, what: string): void {
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > QUOTE_LIMITS.maxAmountCents)
    throw new QuoteEngineError(
      "INVALID_AMOUNT",
      `${what} must be whole centavos 0…${QUOTE_LIMITS.maxAmountCents}, got ${cents}`,
    );
}

function checkRules(rules: QuoteRules): void {
  checkAmount(rules.targetTicketCents, "Target ticket");
  checkAmount(rules.porcelainPerPointCents, "Porcelain per point");
  checkAmount(rules.washingMinimumCents, "Washing minimum");
  for (const [name, bp] of [
    ["High ceiling", rules.highCeilingBp],
    ["Urgent", rules.urgentBp],
  ] as const)
    if (!Number.isSafeInteger(bp) || bp < 0 || bp > 10_000)
      throw new QuoteEngineError("INVALID_AMOUNT", `${name} must be 0…10000 bp, got ${bp}`);
}

/**
 * Price of one unit. B2B clients always get the B2B price; the B2B step is
 * for B2B clients only (B2C clients are priced on the week's test steps).
 */
export function unitPriceCents(service: PricedService, channel: QuoteChannel, step: QuotePriceStep): number {
  checkAmount(service.basePriceCents, `Base price of ${service.id}`);
  checkAmount(service.b2bPriceCents, `B2B price of ${service.id}`);
  if (channel === "B2B") return service.b2bPriceCents;
  if (step.code === B2B_STEP)
    throw new QuoteEngineError("B2B_STEP_FOR_B2C", "The B2B price step applies to B2B clients only");
  if (
    !Number.isSafeInteger(step.multiplierBp) ||
    step.multiplierBp < 1 ||
    step.multiplierBp > QUOTE_LIMITS.maxMultiplierBp
  )
    throw new QuoteEngineError(
      "INVALID_PRICE_STEP",
      `Price step multiplier must be 1…${QUOTE_LIMITS.maxMultiplierBp} bp, got ${step.multiplierBp}`,
    );
  return applyMultiplier(service.basePriceCents, step.multiplierBp);
}

/** Computes a quote from the price list and the rules; throws `QuoteEngineError` on bad input. */
export function computeQuote<S extends PricedService, I extends QuoteEngineItem>(
  input: QuoteEngineInput<I>,
  priceList: readonly S[],
  rules: QuoteRules,
): QuoteResult<S, I> {
  checkRules(rules);
  checkAmount(input.travelFeeCents, "Travel fee");
  if (input.items.length > QUOTE_LIMITS.maxItems)
    throw new QuoteEngineError("TOO_MANY_ITEMS", `A quote has at most ${QUOTE_LIMITS.maxItems} lines`);
  const m = input.modifiers;
  if (
    typeof m.highCeiling !== "boolean" ||
    typeof m.urgent !== "boolean" ||
    !Number.isSafeInteger(m.porcelainPoints) ||
    m.porcelainPoints < 0 ||
    m.porcelainPoints > QUOTE_LIMITS.maxPorcelainPoints
  )
    throw new QuoteEngineError("INVALID_MODIFIERS", "Modifiers: two flags and 0…200 porcelain points");

  const byId = new Map(priceList.map((s) => [s.id, s]));
  const lines = input.items.map((item) => {
    if (!Number.isSafeInteger(item.qty) || item.qty < 1 || item.qty > QUOTE_LIMITS.maxQty)
      throw new QuoteEngineError(
        "INVALID_QUANTITY",
        `Quantity must be 1…${QUOTE_LIMITS.maxQty}, got ${item.qty}`,
      );
    const service = byId.get(item.serviceId);
    if (!service) throw new QuoteEngineError("UNKNOWN_SERVICE", `Unknown service: ${item.serviceId}`);
    const unit = unitPriceCents(service, input.channel, input.step);
    return { item, service, unitPriceCents: unit, sumCents: unit * item.qty };
  });

  const itemsSubtotalCents = sumCents(lines.map((l) => l.sumCents));
  // Caps the subtotal and the total, so percentOf (cents × bp) stays a safe integer.
  if (itemsSubtotalCents > QUOTE_LIMITS.maxAmountCents)
    throw new QuoteEngineError(
      "QUOTE_TOO_LARGE",
      `Items subtotal above ${QUOTE_LIMITS.maxAmountCents} centavos`,
    );
  const installed = lines.filter((l) => !l.service.washing);
  const highCeilingCents = m.highCeiling
    ? percentOf(sumCents(installed.map((l) => l.sumCents)), rules.highCeilingBp)
    : 0;
  // Points without a line to drill for are not charged; an empty quote keeps showing its extras.
  const onlyWashing = lines.length > 0 && installed.length === 0;
  const porcelainCents = onlyWashing ? 0 : m.porcelainPoints * rules.porcelainPerPointCents;
  const urgentCents = m.urgent ? percentOf(itemsSubtotalCents, rules.urgentBp) : 0;
  const modifiersCents = sumCents([highCeilingCents, porcelainCents, urgentCents]);
  const orderCents = sumCents([itemsSubtotalCents, modifiersCents]);
  const minimumTopUpCents =
    installed.length < lines.length ? Math.max(0, rules.washingMinimumCents - orderCents) : 0;
  const totalCents = sumCents([orderCents, minimumTopUpCents, input.travelFeeCents]);
  if (totalCents > QUOTE_LIMITS.maxAmountCents)
    throw new QuoteEngineError(
      "QUOTE_TOO_LARGE",
      `Quote total above ${QUOTE_LIMITS.maxAmountCents} centavos`,
    );
  return {
    lines,
    itemsSubtotalCents,
    highCeilingCents,
    porcelainCents,
    urgentCents,
    modifiersCents,
    minimumTopUpCents,
    travelFeeCents: input.travelFeeCents,
    totalCents,
    targetOk: totalCents >= rules.targetTicketCents,
    gapToTargetCents: Math.max(0, rules.targetTicketCents - totalCents),
  };
}

export interface QuoteUpsell<S extends PricedService, I extends QuoteEngineItem = QuoteEngineItem> {
  service: S;
  /** Items after picking the chip: the service added (current lines kept as they are), or the combo instead of the items. */
  items: (I | QuoteEngineItem)[];
  /** Price of the added service or combo at the current step. */
  priceCents: number;
  totalAfterCents: number;
}

/**
 * Services and combos that close the gap to the target ticket without a
 * discount: the cheapest single add-on that reaches the target, then every
 * combo that does. Nothing when the target is met or the quote is empty.
 */
export function suggestUpsells<S extends PricedService, I extends QuoteEngineItem>(
  input: QuoteEngineInput<I>,
  priceList: readonly S[],
  rules: QuoteRules,
): QuoteUpsell<S, I>[] {
  const current = computeQuote(input, priceList, rules);
  if (current.targetOk || input.items.length === 0) return [];
  const taken = new Set(input.items.map((i) => i.serviceId));
  const options = priceList
    .filter((s) => s.upsell && !taken.has(s.id))
    .map((service) => {
      const items: (I | QuoteEngineItem)[] = service.combo
        ? [{ serviceId: service.id, qty: 1 }]
        : [...input.items, { serviceId: service.id, qty: 1 }];
      const totalAfterCents = computeQuote({ ...input, items }, priceList, rules).totalCents;
      return {
        service,
        items,
        priceCents: unitPriceCents(service, input.channel, input.step),
        totalAfterCents,
      };
    })
    .filter((u) => u.totalAfterCents >= rules.targetTicketCents);
  const addOns = options.filter((u) => !u.service.combo).sort((a, b) => a.priceCents - b.priceCents);
  const combos = options.filter((u) => u.service.combo);
  return [...addOns.slice(0, 1), ...combos];
}
