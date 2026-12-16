"use client";

import { useLocale, useTranslations } from "next-intl";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { Card, CardLabel } from "@/components/ui/card";
import { financePeriods, type FinancePeriodId, type LedgerEntry, type LedgerType } from "@/demo/finance";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useFinanceData } from "./finance-context";
import {
  breakdown,
  breakdownDimensions,
  byCategory,
  pnlTotals,
  shortRange,
  UNALLOCATED,
  type BreakdownDimension,
  type BreakdownRow,
} from "./logic";

const periodIds = Object.keys(financePeriods) as FinancePeriodId[];

function Chips<T extends string>({
  label,
  options,
  value,
  onChange,
  text,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  text: (v: T) => string;
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-1 overflow-x-auto text-sm">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          aria-pressed={value === o}
          onClick={() => onChange(o)}
          className={cn(
            "min-h-9 rounded-full px-3 whitespace-nowrap",
            value === o ? "bg-ink font-semibold text-white" : "text-ink-soft hover:bg-surface",
          )}
        >
          {text(o)}
        </button>
      ))}
    </div>
  );
}

/** P&L: period selector, statement by category and the breakdown table. */
export function PnlTab({
  entries,
  period,
  onPeriodChange,
  dimension,
  onDimensionChange,
}: {
  /** Ledger as the screen holds it (matched Pix move from "not allocated" to their city). */
  entries: readonly LedgerEntry[];
  period: FinancePeriodId;
  onPeriodChange: (p: FinancePeriodId) => void;
  dimension: BreakdownDimension;
  onDimensionChange: (d: BreakdownDimension) => void;
}) {
  const t = useTranslations("finance");
  const tCities = useTranslations("cities");
  const tChannels = useTranslations("marketing.channels");
  const locale = useLocale();
  const { people, calendar } = useFinanceData();
  const range = calendar.periods[period];
  const totals = pnlTotals(entries, range);
  const rows = breakdown(entries, dimension, range);

  const rowName = (key: string): string => {
    if (key === UNALLOCATED) return t("pnl.unallocated");
    switch (dimension) {
      case "city":
        return tCities(key as "blumenau");
      case "channel":
        return tChannels(key as "meta");
      case "person":
        return people.find((p) => p.id === key)?.displayName[locale] ?? key;
      case "service":
        return t(`services.${key as "curtains"}`);
    }
  };

  const money = (cents: number) => (cents === 0 ? "—" : formatMoneyWhole(cents));
  const columns: Column<BreakdownRow>[] = [
    {
      id: "name",
      header: t(`pnl.dimensions.${dimension}`),
      cell: (r) => (
        <span className={cn(r.key === UNALLOCATED && "text-muted-foreground")}>{rowName(r.key)}</span>
      ),
    },
    {
      id: "income",
      header: t("pnl.income"),
      align: "right",
      sortValue: (r) => r.incomeCents,
      cell: (r) => money(r.incomeCents),
    },
    {
      id: "share",
      header: t("pnl.share"),
      align: "right",
      cell: (r) => (r.incomeCents === 0 ? "—" : `${r.incomeShare}%`),
    },
    {
      id: "expense",
      header: t("pnl.expense"),
      align: "right",
      sortValue: (r) => r.expenseCents,
      cell: (r) => money(r.expenseCents),
    },
    {
      id: "result",
      header: t("pnl.result"),
      align: "right",
      sortValue: (r) => r.resultCents,
      cell: (r) => (
        <span className={cn("font-semibold", r.resultCents < 0 && "text-destructive")}>
          {r.resultCents < 0 ? "−" : ""}
          {formatMoneyWhole(Math.abs(r.resultCents))}
        </span>
      ),
    },
  ];

  const statementLines = (type: LedgerType) =>
    byCategory(entries, type, range).map((l) => (
      <div key={l.category} className="flex justify-between gap-3 pl-3 text-muted-foreground">
        <dt>{t(`categories.${l.category}`)}</dt>
        <dd className="tabular-nums">{formatMoneyWhole(l.amountCents)}</dd>
      </div>
    ));

  return (
    <div className="flex flex-col gap-4">
      <Chips
        label={t("pnl.periodLabel")}
        options={periodIds}
        value={period}
        onChange={onPeriodChange}
        text={(p) => t(`pnl.periods.${p}`, { range: shortRange(calendar.periods[p]) })}
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
        <Card className="gap-3 p-4 text-sm" data-testid="pnl-statement">
          <CardLabel>{t("pnl.statementLabel", { range: shortRange(range) })}</CardLabel>
          <dl className="flex flex-col gap-1.5">
            <div className="flex justify-between gap-3 font-semibold">
              <dt>{t("statement.revenue")}</dt>
              <dd className="tabular-nums" data-testid="pnl-revenue">
                {formatMoneyWhole(totals.incomeCents)}
              </dd>
            </div>
            {statementLines("income")}
            <div className="flex justify-between gap-3 font-semibold">
              <dt>{t("statement.costs")}</dt>
              <dd className="tabular-nums" data-testid="pnl-costs">
                {formatMoneyWhole(totals.expenseCents)}
              </dd>
            </div>
            {statementLines("expense")}
            <div className="border-t border-border" />
            <div className="flex justify-between gap-3 font-bold">
              <dt>{t("statement.profit")}</dt>
              <dd className="text-success tabular-nums" data-testid="pnl-profit">
                {formatMoneyWhole(totals.profitCents)}
              </dd>
            </div>
            {totals.marginPercent !== null && (
              <div className="flex justify-between gap-3 text-muted-foreground">
                <dt>{t("statement.margin")}</dt>
                <dd className="tabular-nums">{totals.marginPercent}%</dd>
              </div>
            )}
          </dl>
        </Card>
        <Card className="gap-3 p-4" data-testid="pnl-breakdown">
          <Chips
            label={t("pnl.dimensionLabel")}
            options={breakdownDimensions}
            value={dimension}
            onChange={onDimensionChange}
            text={(d) => t(`pnl.dimensions.${d}`)}
          />
          <DataTable
            key={dimension}
            columns={columns}
            rows={rows}
            rowKey={(r) => r.key}
            totals={{
              name: t("pnl.total"),
              income: formatMoneyWhole(totals.incomeCents),
              share: totals.incomeCents > 0 ? "100%" : "—",
              expense: formatMoneyWhole(totals.expenseCents),
              result: formatMoneyWhole(totals.profitCents),
            }}
            footnote={t("pnl.footnote", { investment: formatMoneyWhole(totals.investmentCents) })}
          />
        </Card>
      </div>
    </div>
  );
}
