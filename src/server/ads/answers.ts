/**
 * What the ad platforms' answers have in common (C-20, C-23): an account in
 * reais and São Paulo time, figures read exactly or not at all, one row per
 * campaign and day, one total per day.
 */
import { isCalendarDay } from "@/features/finance/opening-cash";
import { MAX_SPEND_COUNT, type SpendFigures } from "@/features/marketing/ad-spend";
import { cutText } from "@/server/audit/mask";
import { AdsError } from "./errors";
import type { AdsDay, AdsRange, AdsReport } from "./types";

export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Null when the text is not JSON: the caller looks for an object anyway. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Makes the error that refuses a whole answer; `platform` is the name in its message. */
export const invalidAnswer = (platform: string) => (what: string) =>
  new AdsError("RESPONSE_INVALID", `${platform}'s answer: ${what}`);
type Invalid = ReturnType<typeof invalidAnswer>;

const TIME_ZONE = "America/Sao_Paulo";

export const notInReais = (platform: string) =>
  new AdsError("CURRENCY", `The ${platform} ad account is not in BRL`);

/** Before anything else: figures in another currency, or cut into other days, are of no use. */
export function checkAccount(platform: string, currency: unknown, zone: unknown): void {
  if (typeof currency !== "string" || typeof zone !== "string")
    throw invalidAnswer(platform)("the account without its currency or time zone");
  if (currency !== "BRL") throw notInReais(platform);
  if (zone !== TIME_ZONE)
    throw new AdsError("TIME_ZONE", `The ${platform} ad account is not in ${TIME_ZONE}`);
}

/** The day of a row, one that was asked for; anything else makes the whole answer unusable. */
export function dayAsked(date: unknown, range: AdsRange, invalid: Invalid): string {
  if (typeof date !== "string" || !isCalendarDay(date)) throw invalid("a row that is not one day");
  if (date < range.from || date > range.to) throw invalid("a day that was not asked for");
  return date;
}

/** A figure written as text ("12.34"), or as a number. */
export const numeric = (value: unknown): string | null =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : null;

/** Left out → null (not known); undefined when it is there and is not a whole number. */
export function countOf(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  const text = numeric(value) ?? "";
  if (!/^\d{1,10}$/.test(text)) return undefined;
  return Number(text) <= MAX_SPEND_COUNT ? Number(text) : undefined;
}

/** Whose row it is; without the campaign's number the whole answer is unusable. */
export function campaignOf(
  id: unknown,
  name: unknown,
  invalid: Invalid,
): Pick<AdsDay, "externalId" | "name"> {
  const externalId = numeric(id) ?? "";
  if (!/^\d{1,30}$/.test(externalId)) throw invalid("a row without its campaign");
  return { externalId, name: typeof name === "string" ? cutText(name, 400) : "" };
}

/** One row as read; a spend of null, or a count of undefined, is there and cannot be read. */
export type ReadRow = Pick<AdsDay, "externalId" | "name" | "date"> & {
  [K in keyof SpendFigures]: SpendFigures[K] | null | undefined;
};

/**
 * One entry per campaign and day. A row whose figures cannot be read is named,
 * so only its campaign-day is left as it was.
 */
export function collectDays(rows: readonly ReadRow[]): Omit<AdsReport, "totals"> {
  const days = new Map<string, AdsDay>();
  const unreadable = new Map<string, AdsReport["unreadable"][number]>();
  for (const { externalId, name, date, spendCents, impressions, clicks, conversations } of rows) {
    const key = `${externalId} ${date}`;
    const day =
      typeof spendCents !== "number" ||
      impressions === undefined ||
      clicks === undefined ||
      conversations === undefined
        ? null
        : { externalId, name, date, spendCents, impressions, clicks, conversations };
    // The same row on two pages counts once; two different rows of one day are not added up blindly.
    const twin = days.get(key);
    if (day && (!twin || JSON.stringify(twin) === JSON.stringify(day))) days.set(key, day);
    else unreadable.set(key, { externalId, name, date });
  }
  for (const key of unreadable.keys()) days.delete(key);
  return { days: [...days.values()], unreadable: [...unreadable.values()] };
}

/** The account's spend per day. With one missing the campaigns could not be compared, so it refuses the answer. */
export function collectTotals(
  rows: readonly { date: string; spendCents: number | null }[],
  invalid: Invalid,
): AdsReport["totals"] {
  const totals = new Map<string, number>();
  for (const { date, spendCents } of rows) {
    if (spendCents === null || (totals.has(date) && totals.get(date) !== spendCents))
      throw invalid("a total of the account that cannot be read");
    totals.set(date, spendCents);
  }
  return [...totals].map(([date, spendCents]) => ({ date, spendCents }));
}
