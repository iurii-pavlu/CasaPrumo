/**
 * Finance downloads (B-06b): the ledger CSV and the accountant package CSV
 * are built and journalled on the server (`/api/exports/...`, export
 * service), never in the browser, so every file has its `export` line.
 */
import type { CityFilter } from "@/components/shell/city-filter";
import type { LedgerTypeFilter } from "./logic";

export interface LedgerExportFilters {
  city: CityFilter;
  type: LedgerTypeFilter;
  onlyMissing: boolean;
}

/** `/api/exports/ledger?city=all&type=expense&missing=1` */
export function ledgerExportUrl({ city, type, onlyMissing }: LedgerExportFilters): string {
  const params = new URLSearchParams({ city, type });
  if (onlyMissing) params.set("missing", "1");
  return `/api/exports/ledger?${params}`;
}

/** `/api/exports/accountant-package?month=2026-11` */
export function packageExportUrl(month: string): string {
  return `/api/exports/accountant-package?${new URLSearchParams({ month })}`;
}
