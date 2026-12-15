"use client";

import { useLocale, useTranslations } from "next-intl";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { financePeriods } from "@/demo/finance";
import { shortRange } from "@/features/finance/logic";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Cell, ColumnKind, Report, ReportCsvLabels, TextRef } from "./builder-logic";
import { useReportsData } from "./reports-context";

/**
 * Words of a report: column headers, names from other sections and the
 * report's own lines. One resolver for the preview, the print page and CSV.
 */
export function useReportLabels(): ReportCsvLabels & {
  type: (type: Report["spec"]["type"]) => string;
  period: (spec: Report["spec"]) => string;
  city: (city: Report["spec"]["city"]) => string;
} {
  const t = useTranslations("reports.builder");
  const tFinance = useTranslations("finance");
  const tChannels = useTranslations("marketing.channels");
  const tMarketing = useTranslations("marketing");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const { people } = useReportsData();

  const text = (ref: TextRef): string => {
    switch (ref.ns) {
      case "line":
        return t(`lines.${ref.key}`, { count: ref.count ?? 0 });
      case "category":
        return tFinance(`categories.${ref.key as "services"}`);
      case "channel":
        return tChannels(ref.key as "meta");
      case "city":
        return tCities(ref.key as "blumenau");
      case "person":
        return people.find((p) => p.id === ref.key)?.displayName[locale] ?? ref.key;
      case "status":
        return tMarketing(`campaignStatus.${ref.key as "active"}`);
      case "localized":
        return ref.value[locale];
      case "raw":
        return ref.value;
    }
  };

  return {
    column: (id) => t(`columns.${id as "line"}`),
    text,
    date: formatDate,
    type: (type) => t(`types.${type}`),
    period: (spec) => t(`periods.${spec.period}`, { range: shortRange(financePeriods[spec.period]) }),
    city: (city) => tCities(city as "blumenau"),
  };
}

const numeric: readonly ColumnKind[] = ["money", "count"];

function CellText({ kind, cell, text }: { kind: ColumnKind; cell: Cell; text: (ref: TextRef) => string }) {
  if (cell === null || cell === undefined) return <>—</>;
  if (typeof cell === "number") {
    if (kind === "money")
      return (
        <span className={cn(cell < 0 && "text-destructive")}>
          {cell < 0 ? "−" : ""}
          {formatMoney(Math.abs(cell))}
        </span>
      );
    return <>{cell}</>;
  }
  if (typeof cell === "string") return <>{kind === "date" ? formatDate(cell) : cell}</>;
  return <>{text(cell)}</>;
}

/** The report as a table with its totals line: preview and print page. */
export function ReportTable({ report, className }: { report: Report; className?: string }) {
  const labels = useReportLabels();
  const align = (kind: ColumnKind, i: number) =>
    cn(numeric.includes(kind) && "text-right tabular-nums", i === 0 && "pl-4", "last:pr-4");
  return (
    <div className={cn("overflow-x-auto", className)}>
      <Table data-testid="report-table" className="text-[13px]">
        <TableHeader>
          <TableRow>
            {report.columns.map((c, i) => (
              <TableHead key={c.id} className={align(c.kind, i)}>
                {labels.column(c.id)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {report.rows.map((r) => (
            <TableRow
              key={r.id}
              data-testid="report-row"
              className={cn(r.emphasis === "group" && "bg-surface font-semibold")}
            >
              {report.columns.map((c, i) => (
                <TableCell
                  key={c.id}
                  className={cn(
                    align(c.kind, i),
                    i === 0 && r.emphasis !== "group" && report.spec.type === "pnl" && "pl-8 text-ink-soft",
                  )}
                >
                  <CellText kind={c.kind} cell={r.cells[c.id] ?? null} text={labels.text} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow data-testid="report-totals" className="font-bold">
            {report.columns.map((c, i) => (
              <TableCell key={c.id} className={align(c.kind, i)}>
                {c.id in report.totals ? (
                  <CellText kind={c.kind} cell={report.totals[c.id]} text={labels.text} />
                ) : null}
              </TableCell>
            ))}
          </TableRow>
        </TableFooter>
      </Table>
    </div>
  );
}
