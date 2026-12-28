import { ReportPrint } from "@/features/reports/report-print";
import { ReportsDataProvider } from "@/features/reports/reports-context";
import { guardPage } from "@/server/access";
import { loadReportPreview, parseReportCity, queryOf } from "@/server/reports/preview";
import { repositories } from "@/server/repositories";

/** Printable report of Reports → Отчёты (S-22): «Печать» journals the export and saves it as a PDF. */
export default async function ReportPrintPage({ searchParams }: PageProps<"/print/report">) {
  const viewer = await guardPage({ module: "reports" });
  const query = queryOf(await searchParams);
  const data = await loadReportPreview(await repositories(), query, viewer?.role ?? null);
  return (
    <ReportsDataProvider data={data}>
      <ReportPrint city={parseReportCity(query.get("city")) ?? "all"} />
    </ReportsDataProvider>
  );
}
