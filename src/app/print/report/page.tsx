import { ReportPrint } from "@/features/reports/report-print";
import { parseReportSpec } from "@/features/reports/builder-logic";
import { guardPage } from "@/server/access";
import { ReportsDataProvider } from "@/features/reports/reports-context";
import { repositories } from "@/server/repositories";

/** Printable report of Reports → Отчёты (S-22): «Печать» saves it as a PDF. */
export default async function ReportPrintPage({ searchParams }: PageProps<"/print/report">) {
  await guardPage({ module: "reports" });
  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const data = await (await repositories()).reports.load();
  return (
    <ReportsDataProvider data={data}>
      <ReportPrint spec={parseReportSpec(one(query.type), one(query.period), one(query.city))} />
    </ReportsDataProvider>
  );
}
