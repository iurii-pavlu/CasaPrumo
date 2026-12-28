import { ReportsScreen } from "@/features/reports/reports-screen";
import { parseJournalDay } from "@/features/reports/journal-data";
import { canSeeJournal } from "@/lib/permissions";
import { guardPage } from "@/server/access";
import { loadReportPreview, queryOf } from "@/server/reports/preview";
import { repositories } from "@/server/repositories";

/**
 * Reports (S-21–S-23): journal and backups, report builder, AI usage. The journal
 * and the backup runs are loaded for the owner only (B-39b); `?day=` picks the
 * journal's day with the database. The builder's report is built here for the
 * reader's role (C-18). Signed in, only the open tab is read; in the demo the
 * browser decides who is looking, so it gets both.
 */
export default async function ReportsPage({ searchParams }: PageProps<"/reports">) {
  const viewer = await guardPage({ module: "reports" });
  const query = queryOf(await searchParams);
  const tab = query.get("tab");
  const repos = await repositories();
  const journalReader = !viewer || canSeeJournal(viewer.role);
  const journal =
    journalReader && (!viewer || (tab !== "builder" && tab !== "ai-usage"))
      ? await repos.reports.journal(parseJournalDay(query.get("day") ?? undefined))
      : null;
  const builder =
    !viewer || tab === "builder" || !journalReader
      ? await loadReportPreview(repos, query, viewer?.role ?? null)
      : null;
  return <ReportsScreen builder={builder} journal={journal} />;
}
