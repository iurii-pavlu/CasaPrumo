/** Pure helpers behind the shared blocks; unit-tested. */

export type SortDirection = "asc" | "desc";

/** Stable sort by a value getter; nulls always last. */
export function sortRows<T>(
  rows: readonly T[],
  get: (row: T) => number | string | null,
  dir: SortDirection,
): T[] {
  return rows
    .map((row, index) => ({ row, index, value: get(row) }))
    .sort((a, b) => {
      if (a.value === null && b.value === null) return a.index - b.index;
      if (a.value === null) return 1;
      if (b.value === null) return -1;
      const cmp =
        typeof a.value === "number" && typeof b.value === "number"
          ? a.value - b.value
          : String(a.value).localeCompare(String(b.value), "pt-BR");
      return (dir === "asc" ? cmp : -cmp) || a.index - b.index;
    })
    .map((x) => x.row);
}

/**
 * Small-n rule (docs/03_screens.md §1, BACKEND §20): a percentage is shown
 * with its counts and greyed when the denominator is below the metric's min_n.
 */
export function smallN(numerator: number, denominator: number, minN: number) {
  const percent = denominator > 0 ? Math.round((numerator / denominator) * 100) : null;
  return { percent, belowMinN: denominator < minN };
}

/** "+55 47 99123-2218" → "+55 47 9····-2218" (keeps country, area, first and last 4 digits). */
export function maskPhone(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  if (digits.length < 10) return "····";
  const country = digits.slice(0, 2);
  const area = digits.slice(2, 4);
  const first = digits.slice(4, 5);
  const last = digits.slice(-4);
  return `+${country} ${area} ${first}····-${last}`;
}

/** "sk-live-1234abcd…a91f" → "••••a91f". */
export function maskSecret(value: string): string {
  return `••••${value.slice(-4)}`;
}

/** Colour of a KPI delta given which direction is good. */
export function deltaTone(delta: number, goodDirection: "up" | "down"): "good" | "bad" | "neutral" {
  if (delta === 0) return "neutral";
  return delta > 0 === (goodDirection === "up") ? "good" : "bad";
}

export type ScoreBand = "good" | "onTrack" | "mid" | "low";

/**
 * OKR score colour band, as in the Goals mockup (owner decision 07/12):
 * ≥ 0.7 green (target met), ≥ 0.5 blue (on track), ≥ 0.3 amber, else red.
 */
export function scoreBand(score: number): ScoreBand {
  if (score >= 0.7) return "good";
  if (score >= 0.5) return "onTrack";
  if (score >= 0.3) return "mid";
  return "low";
}
