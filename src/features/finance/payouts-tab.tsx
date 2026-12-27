"use client";

import { useLocale, useTranslations } from "next-intl";
import { Paperclip } from "lucide-react";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { StatusChip } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { Payout } from "@/demo/finance";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { useFinanceData } from "./finance-context";
import { OverpaymentsCard } from "./overpayments-card";
import { PayModelsCard, UnaccruedCard } from "./payout-owner";
import { daysUntil, payoutTotals } from "./payouts";
import { shortRange } from "./logic";

interface Props {
  payouts: readonly Payout[];
  /** Owner only; absent for read-only roles. */
  onMarkPaid?: (payout: Payout) => void;
  /** Owner with the database: undo a paid payout (B-47 B2b). */
  onUndo?: (payout: Payout) => void;
  /** Owner with the database: pay models and paid orders without pay (B-47 B2b). */
  ownerServer?: boolean;
}

/** Выплаты (S-14): what each person is owed, when, and whether it was paid with proof. */
export function PayoutsTab({ payouts, onMarkPaid, onUndo, ownerServer = false }: Props) {
  const t = useTranslations("finance");
  const { people, payModels, calendar, unaccrued, overpayments } = useFinanceData();
  const locale = useLocale();
  const totals = payoutTotals(payouts);
  const personName = (id: string) => people.find((p) => p.id === id)?.displayName[locale] ?? id;

  const columns: Column<Payout>[] = [
    {
      id: "person",
      header: t("payouts.person"),
      cell: (p) => (
        <div className="flex min-w-36 flex-col">
          <span className="font-medium">{personName(p.personId)}</span>
          <span className="text-xs text-muted-foreground">
            {t(`payouts.models.${payModels.find((m) => m.personId === p.personId)?.type ?? "pct_of_job"}`)}
          </span>
        </div>
      ),
    },
    {
      id: "period",
      header: t("payouts.period"),
      sortValue: (p) => p.period.from,
      cell: (p) => (
        <div className="flex flex-col whitespace-nowrap">
          <span>{shortRange(p.period)}</span>
          <span className="text-xs text-muted-foreground">{t("payouts.jobs", { count: p.jobs })}</span>
        </div>
      ),
    },
    {
      id: "accrued",
      header: t("payouts.accrued"),
      align: "right",
      sortValue: (p) => p.accruedCents,
      cell: (p) => (
        <div className="flex flex-col items-end">
          <span className="font-semibold whitespace-nowrap">{formatMoney(p.accruedCents)}</span>
          {p.adjustments && p.adjustments.length > 0 && (
            <span
              className="flex max-w-64 flex-col text-right text-xs text-muted-foreground"
              data-testid="payout-adjustments"
            >
              <span>{t("payouts.adjustments")}</span>
              {p.adjustments.map((a) => (
                <span key={a.id}>
                  {t("payouts.adjustment", {
                    amount: formatMoney(a.amountCents),
                    order: a.orderNumber,
                    reason: a.reason,
                  })}
                </span>
              ))}
            </span>
          )}
        </div>
      ),
    },
    {
      id: "due",
      header: t("payouts.dueDate"),
      sortValue: (p) => p.dueDate,
      cell: (p) => <span className="whitespace-nowrap">{formatDate(p.dueDate)}</span>,
    },
    {
      id: "status",
      header: t("payouts.status"),
      cell: (p) =>
        p.status === "paid" ? (
          <div className="flex flex-col gap-1">
            <StatusChip tone="green">
              {t("payouts.paidOn", { date: formatDate(p.paidOn ?? calendar.today).slice(0, 5) })}
            </StatusChip>
            {p.method && <span className="text-xs text-muted-foreground">{t(`methods.${p.method}`)}</span>}
            {onUndo && (
              <Button size="sm" variant="ghost" className="justify-start px-0" onClick={() => onUndo(p)}>
                {t("payouts.server.undo")}
              </Button>
            )}
          </div>
        ) : (
          <StatusChip tone="amber">{t("payouts.due")}</StatusChip>
        ),
    },
    {
      id: "proof",
      header: t("payouts.proof"),
      cell: (p) =>
        p.status !== "paid" ? (
          onMarkPaid ? (
            <Button size="sm" variant="outline" onClick={() => onMarkPaid(p)}>
              {t("payouts.markPaid")}
            </Button>
          ) : (
            <span className="text-muted-foreground">—</span>
          )
        ) : p.proof ? (
          <Paperclip className="size-4 text-ink-soft" aria-label={t("payouts.proofAttached")} role="img" />
        ) : (
          <StatusChip tone="amber">{t("payouts.noProof")}</StatusChip>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3" data-testid="payouts-kpis">
        <KpiTile
          className="col-span-2 lg:col-span-1"
          label={t("payouts.kpiDue")}
          value={formatMoney(totals.dueCents)}
          sub={
            totals.nextDueDate
              ? t("payouts.kpiDueSub", {
                  date: formatDate(totals.nextDueDate),
                  days: daysUntil(calendar.today, totals.nextDueDate),
                })
              : t("payouts.kpiNothingDue")
          }
        />
        <KpiTile label={t("payouts.kpiPaid")} value={formatMoney(totals.paidCents)} />
        <KpiTile
          label={t("payouts.kpiPeople")}
          value={String(new Set(payouts.map((p) => p.personId)).size)}
        />
      </div>

      <Card className="gap-3 p-4" data-testid="payouts-table">
        <CardLabel>{t("payouts.label")}</CardLabel>
        <DataTable
          columns={columns}
          rows={payouts}
          rowKey={(p) => p.id}
          totals={{
            person: t("payouts.total"),
            accrued: formatMoney(totals.dueCents + totals.paidCents),
          }}
          footnote={t("payouts.footnote")}
        />
      </Card>

      {ownerServer && <OverpaymentsCard rows={overpayments ?? []} />}
      {ownerServer && <UnaccruedCard rows={unaccrued ?? []} />}
      {ownerServer && <PayModelsCard />}
    </div>
  );
}
