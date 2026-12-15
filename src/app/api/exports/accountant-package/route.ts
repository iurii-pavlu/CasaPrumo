import { NextResponse, type NextRequest } from "next/server";
import { exportDay, ExportNotFound, runExport } from "@/server/exports";
import { isMonth, packageFile, packageFileName } from "@/server/exports/finance";

/**
 * GET /api/exports/accountant-package?month=2026-11: Finance → Пакет
 * бухгалтеру as CSV (S-14, docs/BACKEND.md §4.8), always in Portuguese,
 * journalled as an `export` event. The caller is not known until B-08 and
 * B-10 put the sign-in and the owner/accountant check in front of it.
 */
export async function GET(request: NextRequest) {
  const month = request.nextUrl.searchParams.get("month")?.trim() ?? "";
  if (!isMonth(month)) return NextResponse.json({ error: "bad_month" }, { status: 400 });
  const day = exportDay();
  const fileName = packageFileName(month);
  try {
    const file = await runExport(
      { section: "finance", entityType: "accountant_package", fileName, format: "csv", filters: { month } },
      { headers: request.headers, actor: { actorType: "user", actorId: null, actorRole: null } },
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
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    throw error;
  }
}
