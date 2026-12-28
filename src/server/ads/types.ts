/**
 * What an ad platform tells the panel (C-20, docs/BACKEND.md §20.1): spend per
 * platform campaign and day. Meta Ads is the first; Google Ads (C-23) comes
 * behind the same interface.
 */
import type { CsvChannel, SpendFigures } from "@/features/marketing/ad-spend";

/** Days of the ad account, both included. */
export interface AdsRange {
  from: string;
  to: string;
}

/** One platform campaign on one day. A count the platform left out is null: not known, never zero. */
export interface AdsDay extends SpendFigures {
  externalId: string;
  /** The campaign's name on the platform. */
  name: string;
  date: string;
}

/** A day whose campaign and date are clear but whose figures cannot be read. */
export type AdsUnreadableDay = Pick<AdsDay, "externalId" | "name" | "date">;

export interface AdsReport {
  days: AdsDay[];
  /** What the whole account spent, per day: also what no campaign of `days` stands for. A day without spend has none. */
  totals: Pick<AdsDay, "date" | "spendCents">[];
  unreadable: AdsUnreadableDay[];
}

export interface AdsPlatform {
  readonly channel: CsvChannel;
  /**
   * Every day of the range with delivery, all pages, or an `AdsError`: a caller
   * never gets a part of the answer. A day without delivery has no row.
   */
  dailySpend(range: AdsRange, signal?: AbortSignal): Promise<AdsReport>;
}
