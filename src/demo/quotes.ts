import type { PriceStepId } from "./pricing";
import type { CityId, LocalizedText } from "./types";

/**
 * Quotes of the demo (docs/mockups/Quote.dc.html). Only order #0151 has a
 * saved draft; any other order opens an empty draft built from the order.
 * Names follow docs/BACKEND.md §2: `quotes`, `quote_items`.
 */

export interface QuoteItem {
  serviceId: string;
  qty: number;
  /** Room or detail after the service name: "гостиная". */
  note?: LocalizedText;
  /** Overrides the service phrase in the client message. */
  ptPhrase?: string;
}

export interface QuoteModifiers {
  highCeiling: boolean;
  porcelainPoints: number;
  urgent: boolean;
}

export interface QuoteTravel {
  cityId: CityId;
  /** ISO date of the visit; its weekday is shown on the travel row. */
  date: string;
  /** Charged to the client; R$ 0 on the city's route day. */
  feeCents: number;
  /** Fuel and time, per-city setting, used by the margin estimate. */
  costCents: number;
}

export interface QuoteSeed {
  orderNumber: string;
  title: LocalizedText;
  priceStep: PriceStepId;
  items: QuoteItem[];
  modifiers: QuoteModifiers;
  travel: QuoteTravel;
  /** CAC of the lead's channel this month, used by the margin estimate. */
  adCostCents: number;
  /** Slots offered at the end of the client message, PT-BR. */
  slotsPt: string;
}

export const noModifiers: QuoteModifiers = { highCeiling: false, porcelainPoints: 0, urgent: false };

/** Next route day and travel cost per active city. */
export const travelByCity: Partial<Record<CityId, Omit<QuoteTravel, "cityId">>> = {
  blumenau: { date: "2026-12-09", feeCents: 0, costCents: 2_000 },
  "balneario-camboriu": { date: "2026-12-14", feeCents: 0, costCents: 3_500 },
};

export const quotes: readonly QuoteSeed[] = [
  {
    orderNumber: "#0151",
    title: { ru: "ТВ и рулонная штора", "pt-BR": "TV e persiana rolô" },
    priceStep: "base",
    items: [
      { serviceId: "tv-hidden-cable", qty: 1, ptPhrase: 'a TV 65" com cabos embutidos' },
      {
        serviceId: "roller-blind",
        qty: 1,
        note: { ru: "гостиная", "pt-BR": "sala" },
        ptPhrase: "a persiana rolô da sala",
      },
    ],
    modifiers: noModifiers,
    travel: { cityId: "balneario-camboriu", date: "2026-12-14", feeCents: 0, costCents: 3_500 },
    adCostCents: 0,
    slotsPt: "quarta às 9h ou quinta às 14h",
  },
];
