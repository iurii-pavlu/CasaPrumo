"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useCityFilter, type CityFilter } from "@/components/shell/city-filter";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cities } from "@/demo/company";
import type { Role } from "@/demo/types";
import { shortRange } from "@/features/finance/logic";
import { downloadFromServer } from "@/lib/download";
import {
  normalizeSpec,
  periodsFor,
  reportFileName,
  reportTypes,
  type Report,
  type ReportSpec,
  type ReportType,
} from "./builder-logic";
import { reportFor } from "./report-access";
import { useReportsData } from "./reports-context";
import { ReportTable, useReportLabels } from "./report-table";

const selectClass =
  "min-h-9 rounded-lg border border-input bg-white px-2.5 text-[13px] text-ink focus-visible:outline-2 focus-visible:outline-primary";

/** Query of the print page for a report. */
export function printHref(spec: ReportSpec): string {
  return `/print/report?${new URLSearchParams({ type: spec.type, period: spec.period, city: spec.city })}`;
}

/** Notes under a report (source, cash basis, city scope). */
export function ReportNotes({ report }: { report: Report }) {
  const t = useTranslations("reports.builder");
  if (report.notes.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-xs text-muted-foreground" data-testid="report-notes">
      {report.notes.map((n) => (
        <li key={n}>{t(`notes.${n}`, { range: shortRange(report.range) })}</li>
      ))}
    </ul>
  );
}

/**
 * Отчёты (S-22, docs/PLANNER_DEV.md §5.13): type, period and city → a
 * preview table → CSV or PDF. Static in Phase A; the Planner comment comes
 * with the AI in Phase E. Built only through `reportFor(role)`.
 */
export function BuilderTab({ role }: { role: Role }) {
  const t = useTranslations("reports.builder");
  const labels = useReportLabels();
  const [city, setCity] = useCityFilter();
  const [type, setType] = useState<ReportType>("pnl");
  const [period, setPeriod] = useState<ReportSpec["period"]>("week");
  const id = useId();
  // A type offers only the periods it has dated records for (contractors: the campaign week).
  const spec: ReportSpec = normalizeSpec({ type, period, city });
  const sources = useReportsData();
  const report = reportFor(role, spec, sources);
  if (!report) return null;

  // The server builds the file and journals the export (B-06c); the screen only previews.
  const download = () => {
    const file = reportFileName(report);
    const query = new URLSearchParams({
      type: report.spec.type,
      period: report.spec.period,
      city: report.spec.city,
    });
    downloadFromServer(`/api/exports/report?${query}`, file)
      .then(() => toast(t("downloaded", { file })))
      .catch(() => toast.error(t("downloadFailed")));
  };

  return (
    <div className="flex flex-col gap-4" data-testid="report-builder">
      <Card className="gap-3 p-4">
        <h1 className="text-lg font-bold">{t("title")}</h1>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
            <label htmlFor={`${id}-type`}>{t("type")}</label>
            <select
              id={`${id}-type`}
              className={selectClass}
              value={type}
              onChange={(e) => setType(e.target.value as ReportType)}
            >
              {reportTypes.map((r) => (
                <option key={r} value={r}>
                  {labels.type(r)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
            <label htmlFor={`${id}-period`}>{t("period")}</label>
            <select
              id={`${id}-period`}
              className={selectClass}
              value={spec.period}
              onChange={(e) => setPeriod(e.target.value as ReportSpec["period"])}
            >
              {periodsFor(type).map((p) => (
                <option key={p} value={p}>
                  {labels.period({ ...spec, period: p })}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
            <label htmlFor={`${id}-city`}>{t("city")}</label>
            <select
              id={`${id}-city`}
              className={selectClass}
              value={city}
              onChange={(e) => setCity(e.target.value as CityFilter)}
            >
              <option value="all">{labels.city("all")}</option>
              {cities
                .filter((c) => c.status === "active")
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {labels.city(c.id)}
                  </option>
                ))}
            </select>
          </div>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            <Button variant="outline" size="sm" onClick={download}>
              {t("csv")}
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href={printHref(spec)}>{t("pdf")}</Link>
            </Button>
          </div>
        </div>
        <label className="flex items-start gap-2 text-[13px] text-muted-foreground">
          <input type="checkbox" disabled className="mt-0.5 size-4" />
          <span>
            <span className="font-medium text-ink-soft">{t("plannerComment")}</span> · {t("plannerSoon")}
          </span>
        </label>
      </Card>

      <Card className="gap-0 overflow-hidden py-0" data-testid="report-preview">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
          <h2 className="font-semibold">{labels.type(type)}</h2>
          <p className="text-[13px] text-muted-foreground" data-testid="report-caption">
            {t("preview", { range: shortRange(report.range) })} · {labels.city(city)} ·{" "}
            {t("rows", { count: report.rows.length })}
          </p>
        </div>
        {report.rows.length === 0 ? (
          <p className="px-4 py-6 text-sm text-muted-foreground" data-testid="report-empty">
            {t("nothing")}
          </p>
        ) : (
          <ReportTable report={report} />
        )}
        {report.notes.length > 0 && (
          <div className="border-t border-border px-4 py-3">
            <ReportNotes report={report} />
          </div>
        )}
      </Card>
    </div>
  );
}
