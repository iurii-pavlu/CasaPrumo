/**
 * Reports → Отчёты as a file (S-22, B-06c, C-18): the report the builder
 * previews, built on the server from the Reports repository for the asking
 * person's role and journalled by the export service, so the browser never
 * assembles a money file of its own.
 */
import { createTranslator } from "next-intl";
import type { Role } from "@/demo/types";
import {
  parseReportRequest,
  reportCsv,
  reportFileName,
  resolveSpec,
  type ReportSources,
  type ReportSpec,
} from "@/features/reports/builder-logic";
import type { PrintedReport } from "@/features/reports/data";
import type { ReportCalendar } from "@/features/reports/period";
import { reportFor } from "@/features/reports/report-access";
import { reportLabels, type FullTranslate } from "@/features/reports/report-labels";
import type { Locale } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import type { ExportFile } from "@/server/audit/export";
import { parseReportCity } from "@/server/reports/preview";

/** The spec of `/api/exports/report`, or null when a value is not a known one. */
export function parseReportQuery(params: URLSearchParams, calendar: ReportCalendar): ReportSpec | null {
  const request = parseReportRequest(params);
  const city = parseReportCity(params.get("city"));
  return request && city ? resolveSpec(request, city, calendar) : null;
}

/** `csv` is the file itself; `pdf` is the report that the print page prints. */
export type ReportFormat = "csv" | "pdf";

/**
 * The report of `spec` for `role` as CSV in `locale`; null when the role may
 * not build it.
 */
export function reportFile(
  sources: ReportSources,
  role: Role,
  spec: ReportSpec,
  locale: Locale,
): (ExportFile<string> & { fileName: string }) | null {
  const report = reportFor(role, spec, sources);
  if (!report) return null;
  const t = createTranslator({ locale, messages: messages[locale] });
  return {
    content: reportCsv(report, reportLabels(t as unknown as FullTranslate, locale)),
    rowCount: report.rows.length,
    fileName: reportFileName(spec),
  };
}

/** The report of `spec` for `role`, for the print page; null when the role may not build it. */
export function printedReport(
  sources: ReportSources,
  role: Role,
  spec: ReportSpec,
): ExportFile<PrintedReport> | null {
  const report = reportFor(role, spec, sources);
  if (!report) return null;
  return { content: { fileName: reportFileName(spec, "pdf"), report }, rowCount: report.rows.length };
}
