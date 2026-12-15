import { ReportsScreen } from "@/features/reports/reports-screen";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Reports (S-21–S-23): journal and backups, report builder, AI usage. */
export default async function ReportsPage() {
  await guardPage({ module: "reports" });
  const data = await (await repositories()).reports.load();
  return <ReportsScreen data={data} />;
}
