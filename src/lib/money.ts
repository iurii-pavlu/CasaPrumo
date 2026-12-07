/**
 * Money arithmetic in integer centavos (docs/BACKEND.md §1: money is always
 * integer cents). Percentages are basis points: 10000 bp = 100%.
 * Rounding is half away from zero, to the nearest centavo.
 */

/** Rounds a fractional cent amount to whole centavos, half away from zero. */
export function roundCents(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

/** Share of an amount: percentOf(53_000, 4_000) → 21_200 (40% of R$ 530). */
export function percentOf(cents: number, bp: number): number {
  assertCents(cents);
  return roundCents((cents * bp) / 10_000);
}

/** Amount scaled by a multiplier in bp: applyMultiplier(38_000, 12_000) → 45_600 (+20%). */
export function applyMultiplier(cents: number, multiplierBp: number): number {
  return percentOf(cents, multiplierBp);
}

/** Whole percent of a part in a total, 0 when the total is 0: 25_305 of 53_000 → 48. */
export function wholePercent(part: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((part * 100) / total);
}

export function sumCents(values: readonly number[]): number {
  return values.reduce((sum, v) => {
    assertCents(v);
    return sum + v;
  }, 0);
}

function assertCents(value: number): void {
  if (!Number.isSafeInteger(value)) throw new Error(`Money must be integer cents, got ${value}`);
}
