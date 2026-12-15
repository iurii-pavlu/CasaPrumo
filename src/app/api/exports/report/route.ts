import { NextResponse, type NextRequest } from "next/server";
import { LOCALE_COOKIE, resolveLocale } from "@/i18n/config";
import { apiError, authorizeRoute, routeActor } from "@/server/access";
import { ExportNotFound, runExport } from "@/server/exports";
import { parseReportQuery, reportFile } from "@/server/exports/report";
import { specFileName } from "@/features/reports/builder-logic";

/**
 * GET /api/exports/report?type=pnl&period=week&city=all: Reports → Отчёты as
 * CSV (S-22), the previewed table in the reader's language, journalled as an
 * `export` event naming who asked. Needs export rights on Reports (owner and
 * accountant; B-10), checked before the query is read. In the demo (no
 * sign-in) the file is the owner's view, as the demo screen shows by default.
 */
export async function GET(request: NextRequest) {
  const access = await authorizeRoute(request, "reports", "export");
  if (!access.ok) return access.response;
  const spec = parseReportQuery(request.nextUrl.searchParams);
  if (!spec) return apiError(400, "BAD_FILTERS", "The report type, period or city is not valid.");
  const locale = resolveLocale(request.cookies.get(LOCALE_COOKIE)?.value);
  const role = access.viewer?.role ?? "owner";
  // The name depends only on the spec, so the journal line can carry it before the file is built.
  const fileName = specFileName(spec);
  try {
    const file = await runExport(
      {
        section: "reports",
        entityType: "report",
        fileName,
        format: "csv",
        filters: { type: spec.type, period: spec.period, city: spec.city, locale },
      },
      { headers: request.headers, actor: routeActor(access.viewer) },
      async (repositories) => {
        const built = reportFile(await repositories.reports.load(), role, spec, locale);
        if (!built) throw new ExportNotFound(`report for ${role}`);
        return built;
      },
    );
    return new NextResponse(file.content, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ExportNotFound) return apiError(403, "FORBIDDEN", "This role may not do this.");
    throw error;
  }
}
