/**
 * What the report builder shows (C-18): the asked report, built on the server
 * (`src/server/reports/preview.ts`) and handed to the screen and the print page
 * through `ReportsDataProvider`. Only the finished tables travel to the browser,
 * never the orders, clients or ledger rows they were summed from.
 */
import type { CityFilter } from "@/components/shell/city-filter";
import type { Role } from "@/demo/types";
import type { Report, ReportSpec } from "./builder-logic";
import type { ReportCalendar } from "./period";

/** One report under every city tab, so a change of city needs no new request. */
export type ReportByCity = Partial<Record<CityFilter, Report>>;

export interface ReportsData {
  calendar: ReportCalendar;
  /** What the tables answer, dates included. */
  spec: Omit<ReportSpec, "city">;
  /**
   * The tables by reader: the signed-in person's role alone, or in the demo,
   * whose role lives in the browser, every role that may build the report.
   */
  reports: Partial<Record<Role, ReportByCity>>;
}

/** The answer of `/api/exports/report?format=pdf`: what the print page prints, journalled. */
export interface PrintedReport {
  fileName: string;
  report: Report;
}
