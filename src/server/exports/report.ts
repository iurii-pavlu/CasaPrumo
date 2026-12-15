/**
 * Reports → Отчёты as CSV (S-22, B-06c): the report the builder previews,
 * built on the server from the Reports repository for the asking person's
 * role and journalled by the export service, so the browser never assembles
 * a money file of its own.
 */
import { createTranslator } from "next-intl";
import type { CityFilter } from "@/components/shell/city-filter";
import { cities } from "@/demo/company";
import type { Role } from "@/demo/types";
import {
  normalizeSpec,
  reportCsv,
  reportFileName,
  reportPeriods,
  reportTypes,
  type ReportSpec,
  type ReportType,
} from "@/features/reports/builder-logic";
import type { ReportsData } from "@/features/reports/data";
import { reportFor } from "@/features/reports/report-access";
import { reportLabels, type FullTranslate } from "@/features/reports/report-labels";
import type { FinancePeriodId } from "@/demo/finance";
import type { Locale } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import type { ExportFile } from "@/server/audit/export";

/** The spec of `/api/exports/report`, or null when a value is not a known one. */
export function parseReportQuery(params: URLSearchParams): ReportSpec | null {
  const type = params.get("type") ?? "pnl";
  const period = params.get("period") ?? "week";
  const city = params.get("city") ?? "all";
  if (!(reportTypes as readonly string[]).includes(type)) return null;
  if (!(reportPeriods as readonly string[]).includes(period)) return null;
  if (city !== "all" && !cities.some((c) => c.id === city)) return null;
  // A type offers only the periods it has records for, as on the screen.
  return normalizeSpec({
    type: type as ReportType,
    period: period as FinancePeriodId,
    city: city as CityFilter,
  });
}

/**
 * The report of `spec` for `role` as CSV in `locale`, with its file name;
 * null when the role may not build reports.
 */
export function reportFile(
  data: ReportsData,
  role: Role,
  spec: ReportSpec,
  locale: Locale,
): (ExportFile<string> & { fileName: string }) | null {
  const report = reportFor(role, spec, data);
  if (!report) return null;
  const t = createTranslator({ locale, messages: messages[locale] });
  const labels = reportLabels(t as unknown as FullTranslate, locale, data.people);
  return {
    content: reportCsv(report, labels),
    rowCount: report.rows.length,
    fileName: reportFileName(report),
  };
}
