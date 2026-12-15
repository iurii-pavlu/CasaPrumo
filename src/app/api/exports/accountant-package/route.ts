import { NextResponse, type NextRequest } from "next/server";
import { apiError, authorizeRoute, routeActor } from "@/server/access";
import { exportDay, ExportNotFound, runExport } from "@/server/exports";
import { isMonth, packageFile, packageFileName } from "@/server/exports/finance";

/**
 * GET /api/exports/accountant-package?month=2026-11: Finance → Пакет
 * бухгалтеру as CSV (S-14, docs/BACKEND.md §4.8), always in Portuguese,
 * journalled as an `export` event naming who asked. Needs export rights on
 * Finance (owner and accountant; B-10), checked before the month is read.
 */
export async function GET(request: NextRequest) {
  const access = await authorizeRoute(request, "finance", "export");
  if (!access.ok) return access.response;
  const month = request.nextUrl.searchParams.get("month")?.trim() ?? "";
  if (!isMonth(month)) return apiError(400, "BAD_MONTH", "The month is not valid.");
  const day = exportDay();
  const fileName = packageFileName(month);
  try {
    const file = await runExport(
      { section: "finance", entityType: "accountant_package", fileName, format: "csv", filters: { month } },
      { headers: request.headers, actor: routeActor(access.viewer) },
      async (repositories) => {
        const found = packageFile(await repositories.finance.load(), month, day);
        if (!found) throw new ExportNotFound(`accountant package ${month}`);
        return found;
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
    if (error instanceof ExportNotFound) {
      return apiError(404, "PACKAGE_NOT_FOUND", "No package for this month.");
    }
    throw error;
  }
}
