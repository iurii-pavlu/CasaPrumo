import { NextResponse, type NextRequest } from "next/server";
import { LOCALE_COOKIE, resolveLocale } from "@/i18n/config";
import { apiError, authorizeRoute, routeActor } from "@/server/access";
import { exportDay, runExport } from "@/server/exports";
import { ledgerFile, ledgerFileName, parseLedgerFilters } from "@/server/exports/finance";

/**
 * GET /api/exports/ledger?city=all&type=all&missing=0: Finance → Операции
 * as CSV (S-14), the rows of the tab's filters in the reader's language,
 * journalled as an `export` event naming who asked. Needs export rights on
 * Finance (owner and accountant; B-10), checked before the filters are read.
 */
export async function GET(request: NextRequest) {
  const access = await authorizeRoute(request, "finance", "export");
  if (!access.ok) return access.response;
  const filters = parseLedgerFilters(request.nextUrl.searchParams);
  if (!filters) return apiError(400, "BAD_FILTERS", "The filters are not valid.");
  const locale = resolveLocale(request.cookies.get(LOCALE_COOKIE)?.value);
  const fileName = ledgerFileName(exportDay());
  const file = await runExport(
    {
      section: "finance",
      entityType: "ledger",
      fileName,
      format: "csv",
      filters: { city: filters.city, type: filters.type, onlyMissing: filters.onlyMissing, locale },
    },
    { headers: request.headers, actor: routeActor(access.viewer) },
    async (repositories) => ledgerFile(await repositories.finance.load(), filters, locale),
  );
  return new NextResponse(file.content, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}
