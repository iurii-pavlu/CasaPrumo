import { ReportPrint } from "@/features/reports/report-print";
import { parseReportSpec } from "@/features/reports/builder-logic";

/** Printable report of Reports → Отчёты (S-22): «Печать» saves it as a PDF. */
export default async function ReportPrintPage({ searchParams }: PageProps<"/print/report">) {
  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return <ReportPrint spec={parseReportSpec(one(query.type), one(query.period), one(query.city))} />;
}
