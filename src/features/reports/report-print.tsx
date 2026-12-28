"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { CityFilter } from "@/components/shell/city-filter";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { reportQuery, type ReportSpec } from "./builder-logic";
import { ReportNotes } from "./builder-tab";
import type { PrintedReport } from "./data";
import { longRange } from "./period";
import { useReportsData } from "./reports-context";
import { ReportTable, useReportLabels } from "./report-table";

const noop = () => () => {};

/** False during server rendering, true once the browser knows the demo role. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
}

/** Tables wider than this go on a landscape page. */
const PORTRAIT_COLUMNS = 7;

/**
 * A4 page of a report for «PDF (печать)»: the browser's print dialog saves it
 * as a PDF, so names in Russian and Portuguese both print and no PDF library or
 * font is added. Printing is an export like any other (docs/BACKEND.md §8.1):
 * the button first asks the server, which writes the journal line and answers
 * with the report it recorded, and that report is what prints. Until then the
 * browser's own print command gives a page without figures.
 *
 * Nothing is rendered on the server: the demo role lives in the browser, and the
 * server-side default (owner) must not put the report into the HTML for another
 * role.
 */
export function ReportPrint({ city }: { city: CityFilter }) {
  const t = useTranslations("reports");
  const tShell = useTranslations("shell");
  const labels = useReportLabels();
  const [role] = useDemoRole();
  const hydrated = useHydrated();
  const { calendar, spec: built, reports } = useReportsData();
  const [printed, setPrinted] = useState<PrintedReport | null>(null);
  const [asking, setAsking] = useState(false);

  // Each press answers with a new object, so each opens the dialog, after the page shows the report.
  useEffect(() => {
    if (!printed) return;
    // The browser offers the page's title as the name of the PDF.
    const title = document.title;
    document.title = printed.fileName.replace(/\.pdf$/, "");
    window.print();
    document.title = title;
  }, [printed]);

  if (!hydrated)
    return <div className="min-h-dvh bg-page" aria-busy="true" data-testid="report-print-loading" />;
  const spec: ReportSpec = { ...built, city };
  const allowed = reports[role]?.[city] ?? null;
  const report = allowed && (printed?.report ?? allowed);

  const print = async () => {
    setAsking(true);
    try {
      const res = await fetch(`/api/exports/report?${reportQuery(spec)}&format=pdf`);
      if (!res.ok) throw new Error(`Print refused: ${res.status}`);
      setPrinted((await res.json()) as PrintedReport);
    } catch {
      toast.error(t("print.failed"));
    } finally {
      setAsking(false);
    }
  };

  const back = reportQuery(spec);
  back.delete("city");

  return (
    <div className="min-h-dvh bg-page px-4 py-6 print:bg-white print:p-0">
      <div className="mx-auto flex max-w-[1060px] flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <Button variant="ghost" asChild>
            <Link href={`/reports?tab=builder&${back}`}>{t("print.back")}</Link>
          </Button>
          {report && (
            <Button variant="outline" onClick={print} disabled={asking}>
              {t("print.print")}
            </Button>
          )}
        </div>

        {report ? (
          <>
            {report.columns.length > PORTRAIT_COLUMNS && <style>{"@page { size: A4 landscape; }"}</style>}
            {!printed && (
              <p className="hidden text-sm print:block" data-testid="report-print-first">
                {t("print.useButton")}
              </p>
            )}
            <article
              className={`flex flex-col gap-4 rounded-lg bg-white p-6 text-sm text-ink shadow-[0_8px_32px_rgba(16,28,40,0.12)] md:p-10 print:p-0 print:shadow-none ${printed ? "" : "print:hidden"}`}
              data-testid="report-print"
            >
              <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div className="flex flex-col">
                  <span className="text-lg font-bold tracking-[0.12em]">CASA PRUMO</span>
                  <h1 className="text-xl font-bold">{labels.type(report.spec.type)}</h1>
                </div>
                <p className="text-right text-muted-foreground" data-testid="report-print-range">
                  {longRange(report.spec.range)} · {labels.city(report.spec.city)}
                </p>
              </header>
              {report.rows.length === 0 && !report.outside?.length ? (
                <p className="text-muted-foreground">{t("builder.nothing")}</p>
              ) : (
                <ReportTable report={report} className="print:overflow-visible" />
              )}
              <ReportNotes report={report} today={calendar.today} />
            </article>
          </>
        ) : (
          <p className="rounded-lg bg-white p-6 text-sm text-muted-foreground" data-testid="no-access">
            {tShell("noAccessBody", { role: tShell(`roles.${role}`) })}
          </p>
        )}
      </div>
    </div>
  );
}
