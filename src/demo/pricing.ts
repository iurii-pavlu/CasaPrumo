import type { LocalizedText } from "./types";

/**
 * Demo price list and pricing settings behind the quote calculator (S-10).
 * Prices come from docs/mockups/Quote.dc.html (owner decision Q13) and are
 * demo values; real prices are entered in Settings in Phase B. Names follow
 * docs/BACKEND.md §2: `services`, `price_steps`. Money is integer cents.
 */

export interface Service {
  id: string;
  name: LocalizedText;
  /** Phrase for the PT-BR client message: "para instalar <phrase>", or "lavar <phrase> com alta pressão". */
  ptPhrase: string;
  /** Sold by area (`services.unit = square_meter`): quantity in whole m², prices per m². Absent: per piece. */
  perSquareMeter?: boolean;
  /** Washing, not an installation (`services.work = washing`). */
  washing?: boolean;
  basePriceCents: number;
  b2bPriceCents: number;
  /** `services.consumables_est_cents`, used by the margin estimate. */
  consumablesCents: number;
  /** Offered as an upsell chip when the total is below the target ticket. */
  upsell?: boolean;
  /** A combo replaces the current items when picked from the upsell chips. */
  combo?: boolean;
  /** No longer offered (`services.active = false`): kept so a saved draft still prices. */
  inactive?: boolean;
}

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

export const services: readonly Service[] = [
  {
    id: "tv-hidden-cable",
    name: t("Монтаж ТВ со скрытой укладкой кабеля", "Instalação de TV com cabos embutidos"),
    ptPhrase: "a TV com cabos embutidos",
    basePriceCents: 38_000,
    b2bPriceCents: 32_000,
    consumablesCents: 1_500,
  },
  {
    id: "roller-blind",
    name: t("Рулонная штора", "Persiana rolô"),
    ptPhrase: "a persiana rolô",
    basePriceCents: 15_000,
    b2bPriceCents: 12_000,
    consumablesCents: 700,
  },
  {
    id: "curtain-rod-niche",
    name: t("Карниз в нишу", "Trilho no cortineiro"),
    ptPhrase: "o trilho no cortineiro",
    basePriceCents: 32_000,
    b2bPriceCents: 26_000,
    consumablesCents: 1_200,
  },
  {
    id: "motorized-track",
    name: t("Электрокарниз до 4 м", "Trilho motorizado até 4 m"),
    ptPhrase: "o trilho motorizado",
    basePriceCents: 120_000,
    b2bPriceCents: 99_000,
    consumablesCents: 3_500,
  },
  {
    id: "furniture-assembly",
    name: t("Сборка шкафа", "Montagem de armário"),
    ptPhrase: "o armário",
    basePriceCents: 45_000,
    b2bPriceCents: 38_000,
    consumablesCents: 1_000,
  },
  {
    id: "shelves-mirrors",
    name: t("Полки и зеркала, до 5 точек", "Prateleiras e espelhos, até 5 pontos"),
    ptPhrase: "as prateleiras e espelhos",
    basePriceCents: 25_000,
    b2bPriceCents: 20_000,
    consumablesCents: 800,
    upsell: true,
  },
  // High-pressure washing (B-50): prices are placeholders until the owner sets his own.
  {
    id: "house-facade-wash",
    name: t("Мойка фасада дома высоким давлением", "Lavagem de fachada com alta pressão"),
    ptPhrase: "a fachada da casa",
    basePriceCents: 1_200,
    b2bPriceCents: 1_200,
    consumablesCents: 0,
    perSquareMeter: true,
    washing: true,
  },
  {
    id: "fence-wall-wash",
    name: t("Мойка забора высоким давлением", "Lavagem de muro ou cerca com alta pressão"),
    ptPhrase: "o muro ou a cerca",
    basePriceCents: 600,
    b2bPriceCents: 600,
    consumablesCents: 0,
    perSquareMeter: true,
    washing: true,
  },
  {
    id: "driveway-yard-wash",
    name: t("Мойка подъездной дорожки и двора высоким давлением", "Lavagem de piso externo com alta pressão"),
    ptPhrase: "o piso externo",
    basePriceCents: 1_500,
    b2bPriceCents: 1_500,
    consumablesCents: 0,
    perSquareMeter: true,
    washing: true,
  },
  {
    id: "combo-apartamento-novo",
    name: t("Комбо Apartamento Novo", "Combo Apartamento Novo"),
    ptPhrase: "o combo Apartamento Novo (cortinas em até 4 janelas, TV e prateleiras)",
    basePriceCents: 119_000,
    b2bPriceCents: 99_000,
    consumablesCents: 4_000,
    upsell: true,
    combo: true,
  },
];

export type PriceStepId = "base" | "plus20" | "plus40" | "plus60" | "b2b";

/** `price_steps.multiplier_bp`: the weekly price test (docs/PLANNER_DEV.md §1). */
export const priceSteps: Record<Exclude<PriceStepId, "b2b">, number> = {
  base: 10_000,
  plus20: 12_000,
  plus40: 14_000,
  plus60: 16_000,
};

/** Price step of the current week. */
export const activePriceStep: PriceStepId = "base";

/** Settings that the quote and the margin estimate read (docs/BACKEND.md §4.2, §4.5). */
export interface PricingSettings {
  /** Target average ticket, OKR 1; the quote warns below it. */
  targetTicketCents: number;
  highCeilingBp: number;
  porcelainPerPointCents: number;
  urgentBp: number;
  /** Smallest order with washing in it, before the travel fee. */
  washingMinimumCents: number;
  /** Installer pay model: share of the order. */
  installerShareBp: number;
  /** Tax estimate on revenue. */
  taxBp: number;
  /** Quote validity in days. */
  validityDays: number;
}

/**
 * Demo defaults. The owner changes the target, modifiers and validity in
 * Settings → Компания (A-28a); screens read the current values through
 * `useCompanySettings` (src/features/settings/use-company-settings.ts).
 */
export const pricingSettings: Readonly<PricingSettings> = {
  /** Target average ticket, OKR 1. */
  targetTicketCents: 75_000,
  /** Modifiers. */
  highCeilingBp: 3_000,
  porcelainPerPointCents: 8_000,
  urgentBp: 2_500,
  /** Owner decision 22/12/2026 (B-50). */
  washingMinimumCents: 25_000,
  /** Installer pay model: 40% of the order. */
  installerShareBp: 4_000,
  /** Tax estimate on revenue (MEI regime table, demo value). */
  taxBp: 150,
  /** Quote validity in days. */
  validityDays: 7,
};

export function findService(id: string): Service | undefined {
  return services.find((s) => s.id === id);
}
