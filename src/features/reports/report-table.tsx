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
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ratioText, type Cell, type ColumnKind, type Report, type TextRef } from "./builder-logic";
import { reportLabels, type FullTranslate, type ReportLabels } from "./report-labels";

/** The report's words in the reader's language (see `reportLabels`). */
export function useReportLabels(): ReportLabels {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  return reportLabels(t as unknown as FullTranslate, locale);
}

const numeric: readonly ColumnKind[] = ["money", "count", "ratio"];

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
    return <>{kind === "ratio" ? ratioText(cell) : cell}</>;
  }
  if (typeof cell === "string") return <>{kind === "date" ? formatDate(cell) : cell}</>;
  return <>{text(cell)}</>;
}

/** The report as a table with its totals line and what that leaves out: preview and print page. */
export function ReportTable({ report, className }: { report: Report; className?: string }) {
  const labels = useReportLabels();
  const align = (kind: ColumnKind, i: number) =>
    cn(numeric.includes(kind) && "text-right tabular-nums", i === 0 && "pl-4", "last:pr-4");
  return (
    <div className={cn("overflow-x-auto", className)}>
      <Table
        data-testid="report-table"
        className="text-[13px] print:text-[11px] print:[&_td]:whitespace-normal print:[&_th]:whitespace-normal"
      >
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
          {report.outside?.map((r) => (
            <TableRow key={r.id} data-testid="report-outside" className="font-normal text-ink-soft">
              {report.columns.map((c, i) => (
                <TableCell key={c.id} className={cn(align(c.kind, i), i === 0 && "whitespace-normal")}>
                  <CellText kind={c.kind} cell={r.cells[c.id] ?? null} text={labels.text} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableFooter>
      </Table>
    </div>
  );
}
