"use client";

import { useId, useOptimistic, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useCityFilter, type CityFilter } from "@/components/shell/city-filter";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cities } from "@/demo/company";
import type { Role } from "@/demo/types";
import type { Period } from "@/features/finance/logic";
import { MIN_N } from "@/features/metrics/logic";
import { formatDate } from "@/lib/dates";
import { downloadFromServer } from "@/lib/download";
import { cn } from "@/lib/utils";
import {
  periodsFor,
  reportFileName,
  reportQuery,
  type Report,
  type ReportSpec,
  type ReportType,
} from "./builder-logic";
import { EARLIEST_REPORT_DAY, isReportRange, rangeLabel, type ReportPeriodId } from "./period";
import { reportTypesFor } from "./report-access";
import { useReportsData } from "./reports-context";
import { ReportTable, useReportLabels } from "./report-table";

const selectClass =
  "min-h-9 rounded-lg border border-input bg-white px-2.5 text-[13px] text-ink focus-visible:outline-2 focus-visible:outline-primary";

/** Notes under a report (source, cash basis, city scope). */
export function ReportNotes({ report, today }: { report: Report; today: string }) {
  const t = useTranslations("reports.builder");
  if (report.notes.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-xs text-muted-foreground" data-testid="report-notes">
      {report.notes.map((n) => (
        <li key={n.id}>
          {t(`notes.${n.id}`, {
            range: rangeLabel(report.spec.range, today),
            date: n.date ? formatDate(n.date) : "",
            min: MIN_N,
          })}
        </li>
      ))}
    </ul>
  );
}

/**
 * Отчёты (S-22, docs/PLANNER_DEV.md §5.13): type, period and city → a
 * preview table → CSV or PDF. The server builds the table (C-18): type and
 * period live in the address, and the city is the one of the city tabs. The
 * Planner comment comes with the AI in Phase E.
 */
export function BuilderTab({ role }: { role: Role }) {
  const t = useTranslations("reports.builder");
  const labels = useReportLabels();
  const { calendar, spec: built, reports } = useReportsData();
  const [city, setCity] = useCityFilter();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  // What was chosen shows at once; the table follows when the server has built it.
  const [asked, setAsked] = useOptimistic(built);
  const [days, setDays] = useState<Period>(built.range);
  const id = useId();

  const report = reports[role]?.[city] ?? null;

  const ask = (type: ReportType, period: ReportPeriodId, range: Period) => {
    const periods = periodsFor(type, calendar);
    const settled = periods.includes(period) ? period : periods[0]!;
    const next = {
      type,
      period: settled,
      range: settled === "custom" ? range : calendar.periods[settled],
    };
    startTransition(() => {
      setAsked(next);
      const query = new URLSearchParams(params);
      for (const key of ["type", "period", "from", "to"]) query.delete(key);
      query.set("tab", "builder");
      // The city is the tabs' own choice, kept on this device, and not part of the address.
      for (const [key, value] of reportQuery({ ...next, city })) if (key !== "city") query.set(key, value);
      router.replace(`${pathname}?${query}`, { scroll: false });
    });
  };
  const choosePeriod = (period: ReportPeriodId) => {
    // Own days start from the ones on the screen.
    if (period === "custom") setDays(asked.range);
    ask(asked.type, period, asked.range);
  };
  const daysOk = isReportRange(days, calendar.today);
  const chooseDays = (next: Period) => {
    setDays(next);
    if (isReportRange(next, calendar.today)) ask(asked.type, "custom", next);
  };

  // The server builds the file and journals the export (B-06c); the screen only previews.
  const download = (spec: ReportSpec) => {
    const file = reportFileName(spec);
    downloadFromServer(`/api/exports/report?${reportQuery(spec)}`, file)
      .then(() => toast(t("downloaded", { file })))
      .catch(() => toast.error(t("downloadFailed")));
  };
  /** The files are of the table on the screen, so they wait for it. */
  const ready = report !== null && !pending && (asked.period !== "custom" || daysOk);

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
              value={asked.type}
              onChange={(e) => ask(e.target.value as ReportType, asked.period, asked.range)}
            >
              {reportTypesFor(role).map((r) => (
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
              value={asked.period}
              onChange={(e) => choosePeriod(e.target.value as ReportPeriodId)}
            >
              {periodsFor(asked.type, calendar).map((p) => (
                <option key={p} value={p}>
                  {labels.period(p, calendar)}
                </option>
              ))}
            </select>
          </div>
          {asked.period === "custom" &&
            (["from", "to"] as const).map((end) => (
              <div key={end} className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
                <label htmlFor={`${id}-${end}`}>{t(end)}</label>
                <input
                  id={`${id}-${end}`}
                  type="date"
                  className={selectClass}
                  min={EARLIEST_REPORT_DAY}
                  max={calendar.today}
                  value={days[end]}
                  aria-invalid={!daysOk}
                  aria-describedby={daysOk ? undefined : `${id}-days`}
                  onChange={(e) => chooseDays({ ...days, [end]: e.target.value })}
                />
              </div>
            ))}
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
            <Button
              variant="outline"
              size="sm"
              disabled={!ready}
              onClick={() => report && download(report.spec)}
            >
              {t("csv")}
            </Button>
            {ready ? (
              <Button variant="outline" size="sm" asChild>
                <Link href={`/print/report?${reportQuery(report.spec)}`} prefetch={false}>
                  {t("pdf")}
                </Link>
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled>
                {t("pdf")}
              </Button>
            )}
          </div>
        </div>
        {asked.period === "custom" && !daysOk && (
          <p id={`${id}-days`} role="alert" className="text-[13px] text-destructive">
            {t("badDays")}
          </p>
        )}
        <label className="flex items-start gap-2 text-[13px] text-muted-foreground">
          <input type="checkbox" disabled className="mt-0.5 size-4" />
          <span>
            <span className="font-medium text-ink-soft">{t("plannerComment")}</span> · {t("plannerSoon")}
          </span>
        </label>
      </Card>

      {report && (
        <Card
          className={cn("gap-0 overflow-hidden py-0", pending && "opacity-60")}
          data-testid="report-preview"
          aria-busy={pending}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
            <h2 className="font-semibold">{labels.type(report.spec.type)}</h2>
            <p className="text-[13px] text-muted-foreground" data-testid="report-caption">
              {t("preview", { range: rangeLabel(report.spec.range, calendar.today) })} ·{" "}
              {labels.city(report.spec.city)} · {t("rows", { count: report.rows.length })}
            </p>
          </div>
          {report.rows.length === 0 && !report.outside?.length ? (
            <p className="px-4 py-6 text-sm text-muted-foreground" data-testid="report-empty">
              {t("nothing")}
            </p>
          ) : (
            <ReportTable report={report} />
          )}
          {report.notes.length > 0 && (
            <div className="border-t border-border px-4 py-3">
              <ReportNotes report={report} today={calendar.today} />
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
