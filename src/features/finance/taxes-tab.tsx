"use client";

import { useTranslations } from "next-intl";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { StatusChip, type StatusTone } from "@/components/blocks/status-chip";
import { Card, CardLabel } from "@/components/ui/card";
import { company } from "@/demo/company";
import { taxRule } from "@/demo/finance";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { sumCents } from "@/lib/money";
import { useFinanceData } from "./finance-context";
import { annualDeclarationDue, dasSchedule, revenueLimitUsage, type DasRow, type DasStatus } from "./taxes";

const tones: Record<DasStatus, StatusTone> = {
  accruing: "neutral",
  due: "amber",
  overdue: "red",
  paid: "green",
};

/** "2026-11" → "11/2026". */
function competenceLabel(competence: string): string {
  return `${competence.slice(5, 7)}/${competence.slice(0, 4)}`;
}

/** Налоги (S-14): MEI regime, DAS schedule, the yearly ceiling. Every figure is an estimate. */
export function TaxesTab() {
  const t = useTranslations("finance");
  const { ledger: ledgerEntries } = useFinanceData();
  const rows = dasSchedule(taxRule, company.today, ledgerEntries);
  const open = rows.filter((r) => r.status === "due" || r.status === "overdue");
  const next = open[0] ?? rows.find((r) => r.status === "accruing");
  const limit = revenueLimitUsage(taxRule, ledgerEntries, company.today);
  const declaration = annualDeclarationDue(taxRule, limit.year);

  const columns: Column<DasRow>[] = [
    {
      id: "competence",
      header: t("taxes.competence"),
      cell: (r) => <span className="font-medium">{competenceLabel(r.competence)}</span>,
    },
    {
      id: "due",
      header: t("taxes.dueDate"),
      cell: (r) => <span className="whitespace-nowrap">{formatDate(r.dueDate)}</span>,
    },
    {
      id: "amount",
      header: t("taxes.amount"),
      align: "right",
      cell: (r) => <span className="font-semibold whitespace-nowrap">{formatMoney(r.amountCents)}</span>,
    },
    {
      id: "status",
      header: t("taxes.status"),
      cell: (r) => <StatusChip tone={tones[r.status]}>{t(`taxes.statuses.${r.status}`)}</StatusChip>,
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <p
        className="rounded-md bg-warning-soft p-3 text-sm text-[#5C3B00]"
        data-testid="taxes-estimate-banner"
      >
        {t("taxes.banner")}
      </p>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3" data-testid="taxes-kpis">
        <KpiTile
          className="col-span-2 lg:col-span-1"
          label={t("taxes.kpiNext")}
          value={next ? formatMoney(next.amountCents) : "—"}
          sub={next ? t("taxes.kpiNextSub", { date: formatDate(next.dueDate) }) : undefined}
        />
        <KpiTile
          label={t("taxes.kpiOpen")}
          value={formatMoney(sumCents(open.map((r) => r.amountCents)))}
          sub={t("taxes.kpiOpenSub", { count: open.length })}
        />
        <KpiTile
          label={t("taxes.kpiLimit", { year: limit.year })}
          value={`${limit.usedPercent}%`}
          sub={t("taxes.kpiLimitSub", {
            revenue: formatMoney(limit.revenueCents),
            limit: formatMoney(limit.limitCents),
          })}
        />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-3">
        <Card className="gap-3 p-4 text-sm" data-testid="taxes-regime">
          <CardLabel>{t("taxes.regimeLabel")}</CardLabel>
          <p className="text-lg font-bold">{t("taxes.regimeName")}</p>
          <dl className="flex flex-col gap-1.5">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("taxes.das")}</dt>
              <dd className="font-semibold tabular-nums">
                {t("taxes.perMonth", { amount: formatMoney(taxRule.dasMonthlyCents) })}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("taxes.dueRule")}</dt>
              <dd className="text-right">{t("taxes.dueRuleValue", { day: taxRule.dasDueDay })}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("taxes.declaration", { year: limit.year })}</dt>
              <dd>{formatDate(declaration)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("taxes.rulesFrom")}</dt>
              <dd>{formatDate(taxRule.effectiveFrom)}</dd>
            </div>
          </dl>
          <p className="text-xs text-muted-foreground">
            {t("taxes.next", { rate: taxRule.next.firstBracketRateBp / 100 })}
          </p>
        </Card>

        <Card className="gap-3 p-4 lg:col-span-2" data-testid="taxes-das">
          <CardLabel>{t("taxes.dasLabel")}</CardLabel>
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(r) => r.competence}
            footnote={t("taxes.dasFootnote")}
          />
        </Card>

        <Card className="gap-3 p-4 text-sm lg:col-span-3" data-testid="taxes-limit">
          <CardLabel>{t("taxes.limitLabel", { year: limit.year })}</CardLabel>
          <div
            className="h-2 overflow-hidden rounded-full bg-surface"
            role="progressbar"
            aria-valuenow={limit.usedPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t("taxes.limitLabel", { year: limit.year })}
          >
            <div className="h-full bg-primary" style={{ width: `${Math.min(100, limit.usedPercent)}%` }} />
          </div>
          <p>
            {t("taxes.limitText", {
              revenue: formatMoney(limit.revenueCents),
              limit: formatMoney(limit.limitCents),
              remaining: formatMoney(limit.remainingCents),
            })}
          </p>
          <p className="text-xs text-muted-foreground">
            {limit.firstYearMonths !== null
              ? t("taxes.limitFootnoteFirstYear", {
                  year: limit.year,
                  opened: competenceLabel(taxRule.firstCompetence),
                  monthly: formatMoney(taxRule.monthlyRevenueLimitFirstYearCents),
                  months: limit.firstYearMonths,
                  limit: formatMoney(limit.limitCents),
                })
              : t("taxes.limitFootnote", { monthly: formatMoney(taxRule.monthlyRevenueLimitFirstYearCents) })}
          </p>
        </Card>
      </div>
    </div>
  );
}
