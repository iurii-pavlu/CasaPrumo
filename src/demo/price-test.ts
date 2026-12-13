import type { RefusalReason } from "./orders-board";
import type { PriceStepId } from "./pricing";

/**
 * The price test behind Orders → Тест цен (S-07, docs/PLANNER_DEV.md §1 and
 * §3 "Price test analytics"). Each sent quote carries the price step it was
 * priced at (`quotes.price_step_id`, docs/BACKEND.md §2); the table is built
 * from the orders, so moving a card on the pipeline changes it.
 *
 * Demo split of the sprint's 14 quotes (invented): +20% has 6 quotes and 4
 * accepted with no "дорого" refusal (the Orders chat in Market.dc.html);
 * Lucas refused "дорого" at +40%; Vinicius did not answer a Base quote.
 */

/** First day of the test (Orders chat: "тест цен, 26/11–07/12"). */
export const priceTestStart = "2026-11-26";

/** Rows of the table, in order. */
export const priceTestSteps: readonly PriceStepId[] = ["base", "plus20", "plus40", "plus60", "b2b"];

/** Price step of each sent quote, by order number. */
export const quoteStepByOrder: Readonly<Record<string, PriceStepId>> = {
  // Base
  "#0126": "base",
  "#0128": "base",
  "#0129": "base",
  "#0139": "base",
  "#0143": "base",
  // +20%
  "#0130": "plus20",
  "#0131": "plus20",
  "#0142": "plus20",
  "#0144": "plus20",
  "#0145": "plus20",
  "#0146": "plus20",
  // +40%
  "#0125": "plus40",
  "#0127": "plus40",
  "#0138": "plus40",
};

/** Refusal reasons of the seed's lost orders (cards moved to "Потерян" in the demo carry their own). */
export const seedRefusalReasons: Readonly<Record<string, RefusalReason>> = {
  "#0138": "too_expensive",
  "#0139": "no_reply",
};

/**
 * Ceiling rule (docs/PLANNER_DEV.md §3): a step is the price ceiling when more
 * than half of its refusals are "дорого" and it has at least `minQuotes` quotes.
 * Below `minQuotes` the row is greyed "мало данных".
 */
export const priceTestRule = { minQuotes: 30, tooExpensiveShareBp: 5_000 } as const;
