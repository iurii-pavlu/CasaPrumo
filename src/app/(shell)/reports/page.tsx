import { ReportsScreen } from "@/features/reports/reports-screen";
import { guardPage } from "@/server/access";

/** Reports (S-21–S-23): journal and backups, report builder, AI usage. */
export default async function ReportsPage() {
  await guardPage({ module: "reports" });
  return <ReportsScreen />;
}
