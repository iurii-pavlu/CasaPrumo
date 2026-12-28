import type { AiPrices } from "./types";

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  searches: number;
}

/** Price of a call in millionths of a US dollar, rounded up. Whole numbers all the way (BACKEND §1). */
export function costUsdMicros(prices: AiPrices, usage: AiUsage): number {
  // US cents per million tokens ÷ 100 = millionths of a dollar per token.
  const tokens =
    usage.inputTokens * prices.inputCentsPerMtok + usage.outputTokens * prices.outputCentsPerMtok;
  return Math.ceil(tokens / 100) + usage.searches * prices.searchCentsPerK * 10;
}

/** A provider's own figure in dollars (0.02665) as millionths; null when it is not a price. */
export function usdToMicros(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1000) return null;
  return Math.ceil(Number((value * 1e6).toFixed(3)));
}
