/**
 * The price list the quote calculator, the add-item sheet, the partner card
 * and Settings → Компания read (B-06c): the services with their base and
 * B2B prices and the multipliers of the price-test steps. In the demo it is
 * `src/demo/pricing.ts`; with the database it is loaded on the server from
 * `services` and `price_steps` (the same rows the quote engine prices with)
 * and handed down through `PriceListProvider`.
 */
import { activePriceStep, priceSteps, services, type PriceStepId, type Service } from "@/demo/pricing";

/** Steps the owner can make the week's step; B2B prices apply by client, not by week. */
export type WeeklyStepId = Exclude<PriceStepId, "b2b">;
export const allWeeklySteps: readonly WeeklyStepId[] = ["base", "plus20", "plus40", "plus60"];

export interface PriceList {
  /**
   * Every service a quote may name, in list order. A service no longer offered
   * stays (`inactive`) so a saved draft still prices; pickers leave it out.
   */
  services: readonly Service[];
  /** `multiplier_bp` of each weekly step in force; a step not in force is missing. */
  steps: Partial<Record<WeeklyStepId, number>>;
  /** The step new quotes get until the owner picks another on Orders → Тест цен. */
  defaultStep: WeeklyStepId;
}

export const demoPriceList: PriceList = {
  services,
  steps: priceSteps,
  defaultStep: activePriceStep as WeeklyStepId,
};

/** The weekly steps in force, in their fixed order. */
export function stepsInForce(list: PriceList): WeeklyStepId[] {
  return allWeeklySteps.filter((s) => list.steps[s] !== undefined);
}

/** Services offered for new items, upsells and the price lists on screen. */
export function offeredServices(list: PriceList): Service[] {
  return list.services.filter((s) => !s.inactive);
}

export function findServiceIn(list: PriceList, id: string): Service | undefined {
  return list.services.find((s) => s.id === id);
}
