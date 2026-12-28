import { NextResponse, type NextRequest } from "next/server";
import { panelRange, panelReportFileName } from "@/features/contractor/data";
import { LOCALE_COOKIE, resolveLocale } from "@/i18n/config";
import { AccessDenied, apiError, authorizeRoute, routeActor } from "@/server/access";
import { ExportNotFound, exportDay, runExport } from "@/server/exports";
import { contractorReportFile, parsePanelReportQuery } from "@/server/exports/contractor";

/**
 * GET /api/exports/contractor-report?c=<user id>&period=7&city=all: «Скачать
 * отчёт» of the contractor panel (S-25, C-15) as CSV in the reader's language,
 * journalled as an `export` event naming who asked and whose report it is.
 * Needs export rights on the panel (the owner, and a contractor for their own
 * report: another `c` is a 403). Not in the demo, whose screen builds the file.
 */
export async function GET(request: NextRequest) {
  const access = await authorizeRoute(request, "partner-panel", "export");
  if (!access.ok) return access.response;
  const query = parsePanelReportQuery(request.nextUrl.searchParams);
  if (!query) return apiError(400, "BAD_FILTERS", "The contractor, period or city is not valid.");
  const locale = resolveLocale(request.cookies.get(LOCALE_COOKIE)?.value);
  const range = panelRange(query.period, exportDay());
  const fileName = panelReportFileName(range, query.city);
  try {
    const file = await runExport(
      {
        section: "marketing",
        entityType: "contractor_report",
        fileName,
        format: "csv",
        filters: { contractorId: query.contractorId, ...range, city: query.city, locale },
      },
      { headers: request.headers, actor: routeActor(access.viewer) },
      async (repositories) => {
        const built = contractorReportFile(await repositories.contractor.load(query), query.city, locale);
        if (!built) throw new ExportNotFound("contractor report");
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
    if (error instanceof ExportNotFound)
      return apiError(404, "NOT_FOUND", "There is no such contractor report.");
    if (error instanceof AccessDenied) return apiError(403, "FORBIDDEN", "This role may not do this.");
    throw error;
  }
}
