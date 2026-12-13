/**
 * Reports → Расход ИИ (S-23): month total against the daily cap, per day
 * and per person (docs/BACKEND.md §2 `ai_usage_daily`, §11). Pure functions;
 * money in integer centavos.
 */
import type { AiModelId, AiUsageDay } from "@/demo/ai-usage";
import type { Period } from "@/features/finance/logic";
import { csvCell, csvDocument, csvInteger, csvMoney } from "@/lib/csv";
import { sumCents } from "@/lib/money";

export interface AiDayTotal {
  date: string;
  costCents: number;
  /** Cost reached or passed the daily cap. */
  capReached: boolean;
}

export interface AiUsageSummary {
  totalCents: number;
  byModel: Record<AiModelId, number>;
  days: AiDayTotal[];
  /** Most expensive day; null without usage. */
  maxDay: AiDayTotal | null;
  capReachedDays: number;
  questions: number;
  refusedByFilter: number;
  tokensIn: number;
  tokensOut: number;
}

function datesOf(period: Period): string[] {
  const out: string[] = [];
  const [y, m, d] = period.from.split("-").map(Number);
  for (let day = new Date(Date.UTC(y, m - 1, d)); ; day.setUTCDate(day.getUTCDate() + 1)) {
    const iso = day.toISOString().slice(0, 10);
    if (iso > period.to) break;
    out.push(iso);
  }
  return out;
}

/** Totals for the period; every calendar day appears, also days without usage. */
export function aiUsageSummary(
  rows: readonly AiUsageDay[],
  period: Period,
  capCents: number,
): AiUsageSummary {
  const scoped = rows.filter((r) => r.date >= period.from && r.date <= period.to);
  const cost = (pick: (r: AiUsageDay) => boolean) => sumCents(scoped.filter(pick).map((r) => r.costCents));
  const days = datesOf(period).map((date) => {
    const costCents = cost((r) => r.date === date);
    return { date, costCents, capReached: costCents >= capCents };
  });
  const maxDay = days.reduce<AiDayTotal | null>(
    (best, d) => (d.costCents > 0 && (!best || d.costCents > best.costCents) ? d : best),
    null,
  );
  const count = (pick: (r: AiUsageDay) => number) => scoped.reduce((n, r) => n + pick(r), 0);
  return {
    totalCents: cost(() => true),
    byModel: {
      claudeReports: cost((r) => r.model === "claudeReports"),
      deepseekPro: cost((r) => r.model === "deepseekPro"),
      deepseekFlash: cost((r) => r.model === "deepseekFlash"),
    },
    days,
    maxDay,
    capReachedDays: days.filter((d) => d.capReached).length,
    questions: count((r) => r.questions),
    refusedByFilter: count((r) => r.refusedByFilter),
    tokensIn: count((r) => r.tokensIn),
    tokensOut: count((r) => r.tokensOut),
  };
}

/** Table rows for one person or everyone, newest day first, then by cost. */
export function aiUsageRows(rows: readonly AiUsageDay[], userId: string | "all"): AiUsageDay[] {
  return rows
    .filter((r) => userId === "all" || r.userId === userId)
    .sort((a, b) => b.date.localeCompare(a.date) || b.costCents - a.costCents);
}

/** People who used AI in the rows, in first-seen order. */
export function aiUsers(rows: readonly AiUsageDay[]): string[] {
  return [...new Set(rows.map((r) => r.userId))];
}

/** Questions a person asked on a day (the installer's «8 de 20 perguntas hoje»). */
export function questionsOn(rows: readonly AiUsageDay[], userId: string, date: string): number {
  return rows.filter((r) => r.userId === userId && r.date === date).reduce((n, r) => n + r.questions, 0);
}

export interface AiUsageCsvLabels {
  headers: readonly [string, string, string, string, string, string, string, string];
  user: (id: string) => string;
  model: (id: AiModelId) => string;
  date: (iso: string) => string;
}

/** The table as CSV, same rules as every export (src/lib/csv.ts). */
export function aiUsageCsv(rows: readonly AiUsageDay[], labels: AiUsageCsvLabels): string {
  return csvDocument([
    labels.headers.map(csvCell),
    ...rows.map((r) => [
      csvCell(labels.date(r.date)),
      csvCell(labels.user(r.userId)),
      csvCell(labels.model(r.model)),
      csvInteger(r.questions),
      csvInteger(r.tokensIn),
      csvInteger(r.tokensOut),
      csvMoney(r.costCents),
      csvInteger(r.refusedByFilter),
    ]),
  ]);
}
