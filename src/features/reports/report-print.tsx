"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { shortRange } from "@/features/finance/logic";
import type { ReportSpec } from "./builder-logic";
import { ReportNotes } from "./builder-tab";
import { reportFor } from "./report-access";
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

/**
 * A4 page of a report for «PDF (печать)»: the browser's print dialog saves it
 * as a PDF, no PDF library needed in Phase A. Built through `reportFor`, so
 * a role without Reports sees nothing here either. Nothing is rendered on the
 * server: the demo role lives in the browser, and the server-side default
 * (owner) must not put the report into the HTML for another role.
 */
export function ReportPrint({ spec }: { spec: ReportSpec }) {
  const t = useTranslations("reports");
  const tShell = useTranslations("shell");
  const labels = useReportLabels();
  const [role] = useDemoRole();
  const hydrated = useHydrated();
  const sources = useReportsData();
  if (!hydrated)
    return <div className="min-h-dvh bg-page" aria-busy="true" data-testid="report-print-loading" />;
  const report = reportFor(role, spec, sources);

  return (
    <div className="min-h-dvh bg-page px-4 py-6 print:bg-white print:p-0">
      <div className="mx-auto flex max-w-[1060px] flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <Button variant="ghost" asChild>
            <Link href="/reports?tab=builder">{t("print.back")}</Link>
          </Button>
          {report && (
            <Button variant="outline" onClick={() => window.print()}>
              {t("print.print")}
            </Button>
          )}
        </div>

        {report ? (
          <article
            className="flex flex-col gap-4 rounded-lg bg-white p-6 text-sm text-ink shadow-[0_8px_32px_rgba(16,28,40,0.12)] md:p-10 print:p-0 print:shadow-none"
            data-testid="report-print"
          >
            <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
              <div className="flex flex-col">
                <span className="text-lg font-bold tracking-[0.12em]">CASA PRUMO</span>
                <h1 className="text-xl font-bold">{labels.type(spec.type)}</h1>
              </div>
              <p className="text-right text-muted-foreground">
                {shortRange(report.range)} · {labels.city(spec.city)}
              </p>
            </header>
            <ReportTable report={report} className="print:overflow-visible" />
            <ReportNotes report={report} />
          </article>
        ) : (
          <p className="rounded-lg bg-white p-6 text-sm text-muted-foreground" data-testid="no-access">
            {tShell("noAccessBody", { role: tShell(`roles.${role}`) })}
          </p>
        )}
      </div>
    </div>
  );
}
