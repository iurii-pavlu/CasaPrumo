import { NextResponse, type NextRequest } from "next/server";
import { parseJournalDay } from "@/features/reports/journal-data";
import { LOCALE_COOKIE, resolveLocale } from "@/i18n/config";
import { canSeeJournal } from "@/lib/permissions";
import { apiError, authorizeRoute, routeActor } from "@/server/access";
import { runExport } from "@/server/exports";
import { journalFile } from "@/server/exports/journal";
import { journalFileName } from "@/features/reports/journal-logic";

/**
 * GET /api/exports/journal?day=YYYY-MM-DD: one day of the activity journal as
 * CSV (S-21, B-39b), in the reader's language, journalled as an `export`
 * event naming who asked. Reports export rights and the owner's role (the
 * journal is the owner's alone, BACKEND §8.1) are checked before the day is read.
 */
export async function GET(request: NextRequest) {
  const access = await authorizeRoute(request, "reports", "export");
  if (!access.ok) return access.response;
  if (access.viewer && !canSeeJournal(access.viewer.role))
    return apiError(403, "FORBIDDEN", "This role may not do this.");
  const day = parseJournalDay(request.nextUrl.searchParams.get("day"));
  if (!day) return apiError(400, "BAD_DAY", "The day is not a date like 2026-12-07.");
  const locale = resolveLocale(request.cookies.get(LOCALE_COOKIE)?.value);
  const fileName = journalFileName(day);
  const file = await runExport(
    { section: "reports", entityType: "audit_journal", fileName, format: "csv", filters: { day, locale } },
    { headers: request.headers, actor: routeActor(access.viewer) },
    async (repositories) => {
      const data = await repositories.reports.journal(day);
      // A day without entries falls back to another day on the screen; the file is the day asked.
      return journalFile(data.day === day ? data : { ...data, day, events: [] }, locale);
    },
  );
  return new NextResponse(file.content, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}
