import { ReportsScreen } from "@/features/reports/reports-screen";
import { parseJournalDay } from "@/features/reports/journal-data";
import { canSeeJournal } from "@/lib/permissions";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/**
 * Reports (S-21–S-23): journal and backups, report builder, AI usage. The journal
 * and the backup runs are loaded for the owner only (B-39b); `?day=` picks the
 * journal's day with the database.
 */
export default async function ReportsPage({ searchParams }: PageProps<"/reports">) {
  const viewer = await guardPage({ module: "reports" });
  const query = await searchParams;
  const day = parseJournalDay(Array.isArray(query.day) ? query.day[0] : query.day);
  const repos = await repositories();
  const data = await repos.reports.load();
  // The demo (no sign-in) carries the demo journal; the screen gates it by the chosen role.
  const journal = !viewer || canSeeJournal(viewer.role) ? await repos.reports.journal(day) : null;
  return <ReportsScreen data={data} journal={journal} />;
}
