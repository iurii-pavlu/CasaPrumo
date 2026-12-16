/**
 * The opening cash form (B-06d): the cash balance on a given day, from which
 * Finance counts the ledger. The owner sets it once; after that a change is a
 * correction, with a reason, that the owner confirms before it is saved.
 * Pure and shared by the screen and the server: the server parses again and
 * never trusts the screen's numbers.
 */

/** A balance above R$ 10 000 000 either way is a typing mistake for this business. */
export const MAX_OPENING_CASH_CENTS = 1_000_000_000;
/** The earliest day the opening cash may be on (before any ledger the app keeps). */
export const EARLIEST_OPENING_DAY = "2020-01-01";
export const REASON_MIN = 5;
export const REASON_MAX = 300;

export type OpeningCashMode = "set" | "correct";

export interface OpeningCashDraft {
  amount: string;
  on: string;
  reason: string;
}

export interface OpeningCashValue {
  cents: number;
  on: string;
}

export type OpeningCashField = "amount" | "on" | "reason";
export type OpeningCashErrors = Partial<
  Record<OpeningCashField, "amount" | "range" | "date" | "future" | "reason">
>;

export type OpeningCashParse =
  { ok: true; value: OpeningCashValue; reason: string | null } | { ok: false; errors: OpeningCashErrors };

/**
 * "R$ 3.440,00", "3440", "-1.250,50" → centavos. Zero and a negative balance
 * (an overdraft) are allowed; integer arithmetic only (docs/BACKEND.md §1).
 */
export function parseOpeningCashAmount(input: string): number | null {
  let s = input.replace(/R\$/gi, "").replace(/\s/g, "");
  let sign = 1;
  if (s.startsWith("-") || s.startsWith("−")) {
    sign = -1;
    s = s.slice(1);
  }
  // Thousands dots only in groups of three ("3.440,00"); the comma is the decimal mark.
  const groupedWhole = /^\d{1,3}(\.\d{3})+$/;
  if (s.includes(",")) {
    const parts = s.split(",");
    if (parts.length !== 2) return null;
    const [whole, decimals] = parts as [string, string];
    if (!/^\d+$/.test(whole) && !groupedWhole.test(whole)) return null;
    s = `${whole.replace(/\./g, "")}.${decimals}`;
  } else if (groupedWhole.test(s)) s = s.replace(/\./g, "");
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!match) return null;
  const reais = Number(match[1]);
  const centavos = Number((match[2] ?? "").padEnd(2, "0"));
  const cents = reais * 100 + centavos;
  if (!Number.isSafeInteger(cents)) return null;
  return cents === 0 ? 0 : sign * cents;
}

/** A real calendar day as YYYY-MM-DD. */
export function isCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m! - 1 && date.getUTCDate() === d;
}

/**
 * Checks the form against `today` (São Paulo). A correction needs a reason;
 * setting it the first time does not.
 */
export function parseOpeningCashDraft(
  draft: OpeningCashDraft,
  today: string,
  mode: OpeningCashMode,
): OpeningCashParse {
  const errors: OpeningCashErrors = {};
  const cents = parseOpeningCashAmount(draft.amount);
  if (cents === null) errors.amount = "amount";
  else if (Math.abs(cents) > MAX_OPENING_CASH_CENTS) errors.amount = "range";

  const on = draft.on.trim();
  if (!isCalendarDay(on) || on < EARLIEST_OPENING_DAY) errors.on = "date";
  else if (on > today) errors.on = "future";

  const reason = draft.reason.trim().replace(/\s+/g, " ");
  if (mode === "correct" && (reason.length < REASON_MIN || reason.length > REASON_MAX))
    errors.reason = "reason";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { cents: cents!, on }, reason: mode === "correct" ? reason : null };
}

/** "3440,00" for the amount field. */
export function openingCashField(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)},${String(abs % 100).padStart(2, "0")}`;
}
