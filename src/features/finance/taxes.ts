/**
 * Tax estimates for S-14 «Налоги» (A-24a): MEI DAS schedule and the yearly
 * revenue ceiling, from a `tax_rules`-shaped row. Every figure on screen is
 * an estimate to confirm with the accountant. Money in centavos.
 */
import type { LedgerEntry, TaxRule } from "@/demo/finance";
import { sumCents, wholePercent } from "@/lib/money";

/** "2026-11" → "2026-12". */
export function nextMonth(competence: string): string {
  const [y, m] = competence.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** Saturday and Sunday move to the next Monday. National and local holidays are not handled. */
export function nextBusinessDay(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  const day = d.getUTCDay();
  if (day === 6) d.setUTCDate(d.getUTCDate() + 2);
  else if (day === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** DAS due date for a competence: day 20 of the next month, moved to a business day. */
export function dasDueDate(rule: TaxRule, competence: string): string {
  return nextBusinessDay(`${nextMonth(competence)}-${String(rule.dasDueDay).padStart(2, "0")}`);
}

/**
 * - `accruing`: the competence month has not ended yet;
 * - `due`: the month has ended and the due date is today or later;
 * - `overdue`: the due date has passed without a payment;
 * - `paid`: a tax expense for that competence is in the ledger.
 */
export type DasStatus = "accruing" | "due" | "overdue" | "paid";

export interface DasRow {
  competence: string;
  dueDate: string;
  amountCents: number;
  status: DasStatus;
}

/**
 * DAS rows from the first competence up to the current month. A DAS counts
 * as paid when the ledger has a "taxes" expense dated after its competence
 * month (the slip is paid the next month); each such expense pays one DAS,
 * oldest first.
 */
export function dasSchedule(rule: TaxRule, today: string, ledger: readonly LedgerEntry[]): DasRow[] {
  const current = today.slice(0, 7);
  const taxPayments = ledger
    .filter((e) => e.type === "expense" && e.category === "taxes")
    .map((e) => e.date)
    .sort();
  const rows: DasRow[] = [];
  for (let c = rule.firstCompetence; c <= current; c = nextMonth(c)) {
    const dueDate = dasDueDate(rule, c);
    const paymentIndex = taxPayments.findIndex((d) => d.slice(0, 7) > c);
    let status: DasStatus;
    if (paymentIndex >= 0) {
      taxPayments.splice(paymentIndex, 1);
      status = "paid";
    } else if (c === current) status = "accruing";
    else status = today > dueDate ? "overdue" : "due";
    rows.push({ competence: c, dueDate, amountCents: rule.dasMonthlyCents, status });
  }
  return rows;
}

export interface RevenueLimitUsage {
  year: number;
  revenueCents: number;
  limitCents: number;
  /** Whole percent of the ceiling used. */
  usedPercent: number;
  remainingCents: number;
  /**
   * Months of activity when `year` is the year the MEI opened (the ceiling is
   * then proportional), null for a full year.
   */
  firstYearMonths: number | null;
}

/**
 * Yearly MEI ceiling. In the year the MEI opens it is the monthly ceiling
 * times the months from the opening month to December, a started month
 * counting as whole (LC 123/2006 art. 18-A §2); the opening month is the first
 * DAS competence. An estimate to confirm with the accountant.
 */
export function revenueLimitFor(
  rule: TaxRule,
  year: number,
): { limitCents: number; firstYearMonths: number | null } {
  const [openYear, openMonth] = rule.firstCompetence.split("-").map(Number);
  if (year !== openYear) return { limitCents: rule.annualRevenueLimitCents, firstYearMonths: null };
  const months = 12 - openMonth + 1;
  return {
    limitCents: Math.min(rule.annualRevenueLimitCents, rule.monthlyRevenueLimitFirstYearCents * months),
    firstYearMonths: months,
  };
}

/** Income of the calendar year against the MEI ceiling (all income, with or without an order). */
export function revenueLimitUsage(
  rule: TaxRule,
  ledger: readonly LedgerEntry[],
  today: string,
): RevenueLimitUsage {
  const year = Number(today.slice(0, 4));
  const revenueCents = sumCents(
    ledger
      .filter((e) => e.type === "income" && e.date.startsWith(`${year}-`) && e.date <= today)
      .map((e) => e.amountCents),
  );
  const { limitCents, firstYearMonths } = revenueLimitFor(rule, year);
  return {
    year,
    revenueCents,
    limitCents,
    usedPercent: wholePercent(revenueCents, limitCents),
    remainingCents: Math.max(0, limitCents - revenueCents),
    firstYearMonths,
  };
}

/** Deadline of the yearly MEI declaration for `year` (DASN-SIMEI, filed the next year). */
export function annualDeclarationDue(rule: TaxRule, year: number): string {
  return `${year + 1}-${rule.annualDeclarationDue}`;
}
