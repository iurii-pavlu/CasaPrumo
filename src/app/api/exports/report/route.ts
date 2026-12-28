import { NextResponse, type NextRequest } from "next/server";
import { LOCALE_COOKIE, resolveLocale } from "@/i18n/config";
import { reportFileName } from "@/features/reports/builder-logic";
import { canBuildReport } from "@/features/reports/report-access";
import { apiError, authorizeRoute, routeActor } from "@/server/access";
import { ExportNotFound, runExport } from "@/server/exports";
import { parseReportQuery, printedReport, reportFile, type ReportFormat } from "@/server/exports/report";
import { repositories } from "@/server/repositories";

/**
 * GET /api/exports/report?type=pnl&period=week&city=all[&from=&to=][&format=pdf]:
 * Reports → Отчёты (S-22), the previewed table in the reader's language as CSV,
 * or with `format=pdf` the report the print page prints (JSON). Either is
 * journalled as an `export` event naming who asked, before anything is handed
 * out. Needs export rights on Reports (owner and accountant; B-10), checked
 * before the query is read; a report the role's own screens keep from it is a
 * 403 before any row is read (C-18). In the demo (no sign-in) the file is the
 * owner's view, as the demo screen shows by default.
 */
export async function GET(request: NextRequest) {
  const access = await authorizeRoute(request, "reports", "export");
  if (!access.ok) return access.response;
  const params = request.nextUrl.searchParams;
  const asked = params.get("format") ?? "csv";
  const format: ReportFormat | null = asked === "csv" || asked === "pdf" ? asked : null;
  const calendar = await (await repositories()).reports.calendar();
  const spec = parseReportQuery(params, calendar);
  if (!spec || !format)
    return apiError(400, "BAD_FILTERS", "The report type, period, city or format is not valid.");
  const locale = resolveLocale(request.cookies.get(LOCALE_COOKIE)?.value);
  const role = access.viewer?.role ?? "owner";
  if (!canBuildReport(role, spec.type)) return apiError(403, "FORBIDDEN", "This role may not do this.");
  // The name depends only on the spec, so the journal line can carry it before the file is built.
  const fileName = reportFileName(spec, format);
  const file = await runExport<unknown>(
    {
      section: "reports",
      entityType: "report",
      fileName,
      format,
      filters: { type: spec.type, period: spec.period, ...spec.range, city: spec.city, locale },
    },
    { headers: request.headers, actor: routeActor(access.viewer) },
    async (repos) => {
      const sources = await repos.reports.load(spec);
      const built =
        format === "csv" ? reportFile(sources, role, spec, locale) : printedReport(sources, role, spec);
      if (!built) throw new ExportNotFound(`report for ${role}`);
      return built;
    },
  );
  if (format === "pdf") return NextResponse.json(file.content, { headers: { "Cache-Control": "no-store" } });
  return new NextResponse(file.content as string, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}
