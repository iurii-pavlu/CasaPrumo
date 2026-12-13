/**
 * Finance arithmetic for S-14 (A-23). Pure functions over ledger entries so
 * that Phase B can reuse them against `ledger_entries`. Money in centavos.
 * P&L is on a cash basis: income and expenses on the day they are paid;
 * investments move cash but are not costs.
 */
import type { CityFilter } from "@/components/shell/city-filter";
import type { LedgerCategory, LedgerEntry, LedgerType } from "@/demo/finance";
import { csvAmount, toCsv } from "@/lib/csv";
import { sumCents, wholePercent } from "@/lib/money";

export interface Period {
  from: string;
  to: string;
}

export function inPeriod(entry: Pick<LedgerEntry, "date">, period: Period): boolean {
  return entry.date >= period.from && entry.date <= period.to;
}

export interface PnlTotals {
  incomeCents: number;
  expenseCents: number;
  investmentCents: number;
  profitCents: number;
  /** Profit as a whole percent of income; null without income. */
  marginPercent: number | null;
}

export function pnlTotals(entries: readonly LedgerEntry[], period?: Period): PnlTotals {
  const scoped = period ? entries.filter((e) => inPeriod(e, period)) : entries;
  const sumOf = (type: LedgerType) =>
    sumCents(scoped.filter((e) => e.type === type).map((e) => e.amountCents));
  const incomeCents = sumOf("income");
  const expenseCents = sumOf("expense");
  const profitCents = incomeCents - expenseCents;
  return {
    incomeCents,
    expenseCents,
    investmentCents: sumOf("investment"),
    profitCents,
    marginPercent: incomeCents > 0 ? wholePercent(profitCents, incomeCents) : null,
  };
}

/** Signed effect of an entry on cash. */
export function cashEffect(entry: Pick<LedgerEntry, "type" | "amountCents">): number {
  return entry.type === "income" ? entry.amountCents : -entry.amountCents;
}

/** Cash after every entry up to and including `date`. */
export function cashBalance(openingCents: number, entries: readonly LedgerEntry[], date: string): number {
  return openingCents + sumCents(entries.filter((e) => e.date <= date).map(cashEffect));
}

/** Net cash change on one day (top bar "+R$ 980"). */
export function cashChangeOn(entries: readonly LedgerEntry[], date: string): number {
  return sumCents(entries.filter((e) => e.date === date).map(cashEffect));
}

export interface CategoryLine {
  category: LedgerCategory;
  amountCents: number;
}

/** Amounts by category for one type, biggest first. */
export function byCategory(
  entries: readonly LedgerEntry[],
  type: LedgerType,
  period: Period,
): CategoryLine[] {
  const totals = new Map<LedgerCategory, number>();
  for (const e of entries) {
    if (e.type !== type || !inPeriod(e, period)) continue;
    totals.set(e.category, (totals.get(e.category) ?? 0) + e.amountCents);
  }
  return [...totals.entries()]
    .map(([category, amountCents]) => ({ category, amountCents }))
    .sort((a, b) => b.amountCents - a.amountCents);
}

export const breakdownDimensions = ["city", "channel", "person", "service"] as const;
export type BreakdownDimension = (typeof breakdownDimensions)[number];

/** Key of the row for entries without a value in the dimension. */
export const UNALLOCATED = "unallocated";

export interface BreakdownRow {
  key: string;
  incomeCents: number;
  /** Expenses tied to this row (ads of a city, consumables of an installer…). */
  expenseCents: number;
  resultCents: number;
  /** Share of the period's income, whole percent. */
  incomeShare: number;
}

function dimensionValue(entry: LedgerEntry, dimension: BreakdownDimension): string | undefined {
  switch (dimension) {
    case "city":
      return entry.cityId;
    case "channel":
      return entry.channel;
    case "person":
      return entry.personId;
    case "service":
      return entry.service;
  }
}

/**
 * P&L by city, channel, person or service. Entries without a value go to the
 * "unallocated" row, which comes last, so rows always add up to the totals.
 */
export function breakdown(
  entries: readonly LedgerEntry[],
  dimension: BreakdownDimension,
  period: Period,
): BreakdownRow[] {
  const rows = new Map<string, { incomeCents: number; expenseCents: number }>();
  let periodIncome = 0;
  for (const e of entries) {
    if (e.type === "investment" || !inPeriod(e, period)) continue;
    const key = dimensionValue(e, dimension) ?? UNALLOCATED;
    const row = rows.get(key) ?? { incomeCents: 0, expenseCents: 0 };
    if (e.type === "income") {
      row.incomeCents += e.amountCents;
      periodIncome += e.amountCents;
    } else row.expenseCents += e.amountCents;
    rows.set(key, row);
  }
  return [...rows.entries()]
    .map(([key, r]) => ({
      key,
      ...r,
      resultCents: r.incomeCents - r.expenseCents,
      incomeShare: wholePercent(r.incomeCents, periodIncome),
    }))
    .sort((a, b) => {
      if (a.key === UNALLOCATED) return 1;
      if (b.key === UNALLOCATED) return -1;
      return b.incomeCents - a.incomeCents || b.expenseCents - a.expenseCents;
    });
}

export type LedgerTypeFilter = LedgerType | "all";

/**
 * Ledger rows for the Operations tab, newest first. With a city selected,
 * entries tied to another city and entries without a city are hidden.
 */
export function filterLedger(
  entries: readonly LedgerEntry[],
  type: LedgerTypeFilter,
  city: CityFilter,
): LedgerEntry[] {
  return entries
    .filter((e) => type === "all" || e.type === type)
    .filter((e) => city === "all" || e.cityId === city)
    .sort((a, b) => (a.date === b.date ? b.id.localeCompare(a.id) : b.date.localeCompare(a.date)));
}

/** Expenses without a receipt: the accountant will ask for them. */
export function missingReceipts(entries: readonly LedgerEntry[]): LedgerEntry[] {
  return entries.filter((e) => e.type !== "income" && !e.receipt);
}

/**
 * Parses an amount typed in the "+ Операция" sheet: "1.180,50", "R$ 98" or
 * "98.5" → centavos. Returns null for anything that is not a positive amount
 * with at most two decimals.
 */
export function parseAmountInput(input: string): number | null {
  let s = input.replace(/R\$/gi, "").replace(/\s/g, "");
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!match) return null;
  // Integer arithmetic only (docs/BACKEND.md §1): no float multiplication.
  const reais = Number(match[1]);
  const centavos = Number((match[2] ?? "").padEnd(2, "0"));
  const cents = reais * 100 + centavos;
  return cents > 0 && Number.isSafeInteger(cents) ? cents : null;
}

/** "30/11–06/12" for a period. */
export function shortRange(period: Period): string {
  const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  return `${dm(period.from)}–${dm(period.to)}`;
}

export interface LedgerCsvLabels {
  headers: readonly [string, string, string, string, string, string, string, string];
  type: (type: LedgerType) => string;
  category: (category: LedgerCategory) => string;
  method: (method: LedgerEntry["method"]) => string;
  yes: string;
  no: string;
}

/**
 * The Operations rows as CSV, in the reader's language, oldest first. Amounts
 * carry their sign (expenses and investments negative) so the column sums to
 * the cash change.
 */
export function ledgerCsv(
  entries: readonly LedgerEntry[],
  description: (entry: LedgerEntry) => string,
  labels: LedgerCsvLabels,
): string {
  const rows = [...entries]
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    .map((e) => [
      `${e.date.slice(8, 10)}/${e.date.slice(5, 7)}/${e.date.slice(0, 4)}`,
      labels.type(e.type),
      labels.category(e.category),
      description(e),
      labels.method(e.method),
      csvAmount(cashEffect(e)),
      e.orderNumber ?? "",
      e.receipt ? labels.yes : labels.no,
    ]);
  return toCsv([labels.headers, ...rows]);
}
