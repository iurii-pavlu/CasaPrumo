import { NextResponse, type NextRequest } from "next/server";
import { LOCALE_COOKIE, resolveLocale } from "@/i18n/config";
import { exportDay, runExport } from "@/server/exports";
import { ledgerFile, ledgerFileName, parseLedgerFilters } from "@/server/exports/finance";

/**
 * GET /api/exports/ledger?city=all&type=all&missing=0: Finance → Операции
 * as CSV (S-14), the rows of the tab's filters in the reader's language,
 * journalled as an `export` event. Like the client export (B-06a), the caller
 * is not known until the real sign-in (B-08) and the server-side permission
 * check (B-10, owner and accountant only) are in front of it.
 */
export async function GET(request: NextRequest) {
  const filters = parseLedgerFilters(request.nextUrl.searchParams);
  if (!filters) return NextResponse.json({ error: "bad_filters" }, { status: 400 });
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
    { headers: request.headers, actor: { actorType: "user", actorId: null, actorRole: null } },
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
