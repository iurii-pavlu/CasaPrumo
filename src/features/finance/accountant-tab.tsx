"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Paperclip } from "lucide-react";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { Drawer } from "@/components/blocks/drawer";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { StatusChip } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { company } from "@/demo/company";
import {
  accountantPackageBuildDay,
  nfseByOrder,
  type AccountantPackage,
  type LedgerEntry,
  type UnmatchedPix,
} from "@/demo/finance";
import { downloadCsv } from "@/lib/csv";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { packageContent, packageCsv, packageFileName, type PackageIncome } from "./accountant-package";

interface Props {
  packages: readonly AccountantPackage[];
  ledger: readonly LedgerEntry[];
  pix: readonly UnmatchedPix[];
  /** Owner and accountant. */
  canExport: boolean;
  /** Owner only; absent for read-only roles. */
  onApprove?: (pkg: AccountantPackage) => void;
}

/** "2026-11" → "11/2026". */
function monthLabel(month: string): string {
  return `${month.slice(5, 7)}/${month.slice(0, 4)}`;
}

/**
 * Пакет бухгалтеру (S-14): the month's revenue with NFS-e, expenses with
 * receipts and payouts, as a preview of the PDF and a CSV. The owner checks
 * it and approves sending; the accountant reads and downloads.
 */
export function AccountantTab({ packages, ledger, pix, canExport, onApprove }: Props) {
  const t = useTranslations("finance");
  const locale = useLocale();
  const [month, setMonth] = useState(packages[0]?.month ?? "");
  const [confirming, setConfirming] = useState(false);
  const pkg = packages.find((p) => p.month === month);
  if (!pkg) return null;

  const content = packageContent(
    pkg.month,
    ledger,
    nfseByOrder,
    pix,
    company.today,
    accountantPackageBuildDay,
  );
  const built = company.today >= content.buildDate;
  const issues = (Object.entries(content.issues) as [keyof typeof content.issues, number][]).filter(
    ([, n]) => n > 0,
  );

  const dateCol = {
    id: "date",
    header: t("ledger.date"),
    cell: (e: LedgerEntry) => <span className="whitespace-nowrap tabular-nums">{formatDate(e.date)}</span>,
  };
  const descriptionCol = {
    id: "description",
    header: t("ledger.description"),
    cell: (e: LedgerEntry) => (
      <div className="flex min-w-40 flex-col">
        <span>{e.description[locale]}</span>
        <span className="text-xs text-muted-foreground">{t(`categories.${e.category}`)}</span>
      </div>
    ),
  };
  const amountCol = {
    id: "amount",
    header: t("ledger.amount"),
    align: "right" as const,
    cell: (e: LedgerEntry) => (
      <span className="font-semibold whitespace-nowrap">{formatMoney(e.amountCents)}</span>
    ),
  };
  const receiptCol = {
    id: "receipt",
    header: t("ledger.receipt"),
    cell: (e: LedgerEntry) =>
      e.receipt ? (
        <Paperclip className="size-4 text-ink-soft" aria-label={t("ledger.receiptAttached")} role="img" />
      ) : (
        <StatusChip tone="amber">{t("ledger.receiptMissing")}</StatusChip>
      ),
  };
  const incomeColumns: Column<PackageIncome>[] = [
    { ...dateCol, cell: (i) => dateCol.cell(i.entry) },
    { ...descriptionCol, cell: (i) => descriptionCol.cell(i.entry) },
    {
      id: "nfse",
      header: t("package.nfse"),
      cell: (i) =>
        i.nfse ? (
          <span className="tabular-nums">{i.nfse}</span>
        ) : (
          <StatusChip tone="amber">
            {i.entry.orderNumber ? t("package.noNfse") : t("package.noOrder")}
          </StatusChip>
        ),
    },
    { ...amountCol, cell: (i) => amountCol.cell(i.entry) },
  ];
  const expenseColumns: Column<LedgerEntry>[] = [dateCol, descriptionCol, receiptCol, amountCol];

  const section = (label: string, testId: string, total: number, table: React.ReactNode, count: number) => (
    <Card className="gap-3 p-4" data-testid={testId}>
      <div className="flex items-baseline justify-between gap-2">
        <CardLabel>{label}</CardLabel>
        <span className="text-sm font-semibold tabular-nums">{formatMoney(total)}</span>
      </div>
      {count === 0 ? <p className="text-sm text-muted-foreground">{t("package.none")}</p> : table}
    </Card>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div role="group" aria-label={t("package.month")} className="flex gap-1 text-sm">
          {packages.map((p) => (
            <button
              key={p.month}
              type="button"
              aria-pressed={month === p.month}
              onClick={() => setMonth(p.month)}
              className={cn(
                "min-h-9 rounded-full px-3 whitespace-nowrap",
                month === p.month ? "bg-ink font-semibold text-white" : "text-ink-soft hover:bg-surface",
              )}
            >
              {monthLabel(p.month)}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {canExport && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => downloadCsv(packageFileName(pkg.month), packageCsv(content))}
            >
              {t("package.downloadCsv")}
            </Button>
          )}
          {onApprove && pkg.status === "draft" && built && (
            <Button size="sm" onClick={() => setConfirming(true)}>
              {t("package.send")}
            </Button>
          )}
        </div>
      </div>

      <Card className="gap-2 p-4" data-testid="package-status">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-base font-semibold">
            {t("package.title", { month: monthLabel(pkg.month) })}
          </span>
          {pkg.status === "approved" ? (
            <StatusChip tone="green">
              {t("package.approvedOn", { date: formatDate(pkg.approvedOn ?? company.today) })}
            </StatusChip>
          ) : built ? (
            <StatusChip tone="amber">{t("package.draft")}</StatusChip>
          ) : (
            <StatusChip tone="neutral">{t("package.accruing")}</StatusChip>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {built
            ? t("package.builtOn", { date: formatDate(content.buildDate) })
            : t("package.buildsOn", {
                date: formatDate(content.buildDate),
                to: formatDate(content.period.to),
              })}{" "}
          {pkg.status === "draft" && !onApprove && t("package.ownerSends")}
          {pkg.status === "approved" && t("package.emailLater")}
        </p>
        {issues.length === 0 ? (
          <p className="text-sm text-success" data-testid="package-issues">
            {t("package.noIssues")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm" data-testid="package-issues">
            {issues.map(([key, count]) => (
              <li key={key} className="flex items-center gap-2">
                <span className="size-2 rounded-full bg-warning" aria-hidden />
                {t(`package.issues.${key}`, { count })}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="package-totals">
        <KpiTile label={t("package.income")} value={formatMoney(content.totals.incomeCents)} />
        <KpiTile label={t("package.expenses")} value={formatMoney(content.totals.expenseCents)} />
        <KpiTile label={t("package.payouts")} value={formatMoney(content.totals.payoutsCents)} />
        <KpiTile label={t("package.investments")} value={formatMoney(content.totals.investmentCents)} />
      </div>

      <p className="text-xs text-muted-foreground">{t("package.previewNote")}</p>

      {section(
        t("package.income"),
        "package-income",
        content.totals.incomeCents,
        <DataTable columns={incomeColumns} rows={content.income} rowKey={(i) => i.entry.id} />,
        content.income.length,
      )}
      {section(
        t("package.expensesAndInvestments"),
        "package-expenses",
        content.totals.expenseCents + content.totals.investmentCents,
        <DataTable columns={expenseColumns} rows={content.expenses} rowKey={(e) => e.id} />,
        content.expenses.length,
      )}
      {section(
        t("package.payouts"),
        "package-payouts",
        content.totals.payoutsCents,
        <DataTable columns={expenseColumns} rows={content.payouts} rowKey={(e) => e.id} />,
        content.payouts.length,
      )}

      {onApprove && (
        <Drawer
          open={confirming}
          onOpenChange={setConfirming}
          title={t("package.confirmTitle", { month: monthLabel(pkg.month) })}
          description={t("package.confirmDescription")}
        >
          <div className="flex flex-col gap-3" data-testid="package-confirm">
            {issues.length > 0 ? (
              <div className="rounded-md bg-warning-soft p-2 text-sm">
                <p className="font-medium">{t("package.confirmIssues")}</p>
                <ul className="mt-1 list-disc pl-5">
                  {issues.map(([key, count]) => (
                    <li key={key}>{t(`package.issues.${key}`, { count })}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-sm">{t("package.noIssues")}</p>
            )}
            <div className="flex gap-2">
              <Button
                size="touch"
                className="flex-1"
                onClick={() => {
                  onApprove(pkg);
                  setConfirming(false);
                }}
              >
                {t("package.approve")}
              </Button>
              <Button variant="outline" size="touch" onClick={() => setConfirming(false)}>
                {t("add.cancel")}
              </Button>
            </div>
          </div>
        </Drawer>
      )}
    </div>
  );
}
