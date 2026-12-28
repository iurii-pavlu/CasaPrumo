/**
 * Periods of the report builder (S-22, C-18): the Finance periods, the month
 * before and any days the reader picks. The dates come from the server's
 * calendar, so a report and Finance → P&L cover the same days.
 */
import type { FinancePeriodId } from "@/demo/finance";
import type { Period } from "@/features/finance/logic";

export const reportPeriodIds = ["week", "month", "lastMonth", "sprint", "custom"] as const;
export type ReportPeriodId = (typeof reportPeriodIds)[number];

export interface ReportCalendar {
  /** The São Paulo day; a report covers no later one. */
  today: string;
  periods: Readonly<Record<FinancePeriodId | "lastMonth", Period>>;
  /** The demo has ad figures for its Marketing week only; false with the database. */
  adWeekOnly: boolean;
}

/** The first day a reader may pick: nothing was recorded before the company existed. */
export const EARLIEST_REPORT_DAY = "2020-01-01";

const DAY_MS = 86_400_000;

/** A real calendar day written as "2026-12-07". */
export function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Days a report may cover: real ones, in order, none before the earliest or after today. */
export function isReportRange({ from, to }: Period, today: string): boolean {
  return isDay(from) && isDay(to) && from >= EARLIEST_REPORT_DAY && from <= to && to <= today;
}

export function dayBefore(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
}

/** The whole calendar month before the one of `today`. */
export function lastMonthOf(today: string): Period {
  const to = dayBefore(`${today.slice(0, 8)}01`);
  return { from: `${to.slice(0, 8)}01`, to };
}

/** True for whole calendar months; the running month counts as whole up to today. */
export function isWholeMonths({ from, to }: Period, today: string): boolean {
  const next = new Date(Date.parse(`${to}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  return from.endsWith("-01") && (next.endsWith("-01") || to === today);
}

/** "01/12/2026–07/12/2026" for a file that is read without the screen around it. */
export function longRange({ from, to }: Period): string {
  const full = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  return from === to ? full(from) : `${full(from)}–${full(to)}`;
}

/** "30/11–06/12", with the years when the days are not all of this year. */
export function rangeLabel(range: Period, today: string): string {
  const year = today.slice(0, 4);
  if (range.from.slice(0, 4) !== year || range.to.slice(0, 4) !== year) return longRange(range);
  const short = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  return `${short(range.from)}–${short(range.to)}`;
}
