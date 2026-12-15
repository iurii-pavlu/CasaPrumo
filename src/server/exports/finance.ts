/**
 * Finance files (S-14, B-06b): the Operations ledger as CSV in the reader's
 * language, and the monthly accountant package as CSV in Portuguese. Built
 * on the server from the Finance repository and journalled by the export
 * service, so the browser never assembles a file of its own.
 */
import type { CityFilter } from "@/components/shell/city-filter";
import { cities } from "@/demo/company";
import { accountantPackageBuildDay } from "@/demo/finance";
import { packageContent, packageCsv, packageFileName } from "@/features/finance/accountant-package";
import type { FinanceData } from "@/features/finance/data";
import { filterLedger, ledgerCsv, type LedgerTypeFilter } from "@/features/finance/logic";
import type { Locale } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import type { ExportFile } from "@/server/audit/export";

export interface LedgerFilters {
  city: CityFilter;
  type: LedgerTypeFilter;
  /** Only expenses and investments without a receipt. */
  onlyMissing: boolean;
}

const ledgerTypes: readonly LedgerTypeFilter[] = ["all", "income", "expense", "investment"];

/** The filters of `/api/exports/ledger`, or null when one is not a known value. */
export function parseLedgerFilters(params: URLSearchParams): LedgerFilters | null {
  const city = params.get("city") ?? "all";
  const type = params.get("type") ?? "all";
  const missing = params.get("missing") ?? "0";
  if (city !== "all" && !cities.some((c) => c.id === city)) return null;
  if (!(ledgerTypes as readonly string[]).includes(type)) return null;
  if (missing !== "0" && missing !== "1") return null;
  return { city: city as CityFilter, type: type as LedgerTypeFilter, onlyMissing: missing === "1" };
}

/** "casa-prumo-ledger-2026-12-07.csv" */
export function ledgerFileName(day: string): string {
  return `casa-prumo-ledger-${day}.csv`;
}

/** The Operations rows of these filters (what the tab lists) as CSV, in `locale`. */
export function ledgerFile(data: FinanceData, filters: LedgerFilters, locale: Locale): ExportFile<string> {
  const rows = filterLedger(data.ledger, filters.type, filters.city).filter(
    (e) => !filters.onlyMissing || (e.type !== "income" && !e.receipt),
  );
  const m = messages[locale].finance;
  const content = ledgerCsv(rows, (e) => e.description[locale], {
    headers: [
      m.ledger.date,
      m.export.type,
      m.export.category,
      m.ledger.description,
      m.ledger.method,
      m.export.amount,
      m.ledger.order,
      m.ledger.receipt,
    ],
    type: (type) => m.types[type],
    category: (category) => m.categories[category],
    method: (method) => m.methods[method],
    yes: m.export.yes,
    no: m.export.no,
  });
  return { content, rowCount: rows.length };
}

/** "2026-11"; months 01–12 only. */
export const isMonth = (value: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

/** The accountant package of `month` as of `day`, or null when that month has no package. */
export function packageFile(data: FinanceData, month: string, day: string): ExportFile<string> | null {
  if (!data.accountantPackages.some((p) => p.month === month)) return null;
  const content = packageContent(
    month,
    data.ledger,
    data.nfseByOrder,
    data.unmatchedPix,
    day,
    accountantPackageBuildDay,
  );
  return {
    content: packageCsv(content),
    rowCount: content.income.length + content.expenses.length + content.payouts.length,
  };
}

export { packageFileName };
