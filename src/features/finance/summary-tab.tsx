"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { useDemoRole } from "@/components/shell/demo-role";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { LedgerType } from "@/demo/finance";
import { formatDate } from "@/lib/dates";
import { formatMoney, formatMoneyChange, formatMoneyWhole } from "@/lib/format";
import { canEditFinance } from "@/lib/permissions";
import { useFinanceData } from "./finance-context";
import { byCategory, cashBalance, cashChangeOn, missingReceipts, pnlTotals, shortRange } from "./logic";
import type { OpeningCashValue } from "./opening-cash";
import { OpeningCashDrawer } from "./opening-cash-drawer";

function Line({
  label,
  value,
  strong,
  testId,
}: {
  label: string;
  value: string;
  strong?: boolean;
  testId?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={strong ? "font-semibold" : undefined}>{label}</dt>
      <dd className={strong ? "font-bold tabular-nums" : "font-semibold tabular-nums"} data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

/** Сводка: KPI strip, the week's mini P&L, sprint cash flow, missing receipts. */
export function SummaryTab({
  onOpenPnl,
  onShowMissingReceipts,
}: {
  onOpenPnl: () => void;
  onShowMissingReceipts: () => void;
}) {
  const t = useTranslations("finance");
  const { ledger: ledgerEntries, payouts, calendar } = useFinanceData();
  const { periods: financePeriods, today: day, taxRule } = calendar;
  const tCash = useTranslations("finance.openingCash");
  const [role] = useDemoRole();
  const router = useRouter();
  // A value the owner just saved; the page's data catches up on refresh (or, in the demo, never).
  const [savedOpening, setSavedOpening] = useState<OpeningCashValue | null>(null);
  const [editing, setEditing] = useState(false);
  const openingCash = savedOpening ? { ...savedOpening, stored: true } : calendar.openingCash;
  const sinceOpening = ledgerEntries.filter((e) => e.date >= openingCash.on);
  // The next payout still due (the installer app shows the same figure).
  const nextPayout = payouts.find((p) => p.status === "due") ?? payouts[0];
  const tSection = useTranslations("sectionTitles");
  const locale = useLocale();
  const month = pnlTotals(ledgerEntries, financePeriods.month);
  const week = pnlTotals(ledgerEntries, financePeriods.week);
  // The flow card adds up to «Сейчас»: everything from the opening cash's day to today.
  const flow = pnlTotals(ledgerEntries, { from: openingCash.on, to: day });
  const fromSprintStart = openingCash.on === financePeriods.sprint.from;
  const cash = cashBalance(openingCash.cents, sinceOpening, day);
  const today = cashChangeOn(ledgerEntries, day);
  const monthRange = shortRange(financePeriods.month);
  const missing = missingReceipts(ledgerEntries);
  const lines = (type: LedgerType) =>
    byCategory(ledgerEntries, type, financePeriods.week).map((l) => (
      <Line key={l.category} label={t(`categories.${l.category}`)} value={formatMoneyWhole(l.amountCents)} />
    ));

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="finance-kpis">
        <KpiTile
          className="col-span-2 lg:col-span-1"
          label={t("kpi.cash")}
          value={formatMoneyWhole(cash)}
          sub={t("kpi.cashToday", { change: formatMoneyChange(today) })}
          delta={today}
        />
        <KpiTile
          label={t("kpi.revenue", { range: monthRange })}
          value={formatMoneyWhole(month.incomeCents)}
        />
        <KpiTile label={t("kpi.costs", { range: monthRange })} value={formatMoneyWhole(month.expenseCents)} />
        <KpiTile
          label={t("kpi.profit", { range: monthRange })}
          value={formatMoneyWhole(month.profitCents)}
          sub={month.marginPercent === null ? undefined : t("kpi.margin", { percent: month.marginPercent })}
        />
        <KpiTile
          label={t("kpi.taxes")}
          value={formatMoney(taxRule.dasMonthlyCents)}
          sub={t("kpi.taxesSub")}
        />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-3">
        <Card className="gap-3 p-4 text-sm" data-testid="finance-mini-pnl">
          <CardLabel>{t("miniPnl.label", { range: shortRange(financePeriods.week) })}</CardLabel>
          <dl className="flex flex-col gap-1.5">
            <Line label={t("statement.revenue")} value={formatMoneyWhole(week.incomeCents)} strong />
            {lines("income")}
            <div className="border-t border-border" />
            <Line label={t("statement.costs")} value={formatMoneyWhole(week.expenseCents)} strong />
            {lines("expense")}
            <div className="border-t border-border" />
            <div className="flex items-baseline justify-between gap-3">
              <dt className="font-semibold">{t("statement.profit")}</dt>
              <dd className="font-bold text-success tabular-nums" data-testid="finance-week-profit">
                {formatMoneyWhole(week.profitCents)}
              </dd>
            </div>
          </dl>
          {nextPayout && (
            <p className="text-xs text-muted-foreground">
              {t("miniPnl.accrued", {
                amount: formatMoneyWhole(nextPayout.accruedCents),
                date: formatDate(nextPayout.dueDate),
              })}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={onOpenPnl}>
              {t("miniPnl.open")}
            </Button>
            <DiscussButton topic={tSection("finance")} />
          </div>
        </Card>

        <Card className="gap-3 p-4 text-sm" data-testid="finance-cash-flow">
          <CardLabel>
            {fromSprintStart
              ? t("cashFlow.label")
              : t("cashFlow.labelSince", { date: formatDate(openingCash.on) })}
          </CardLabel>
          <dl className="flex flex-col gap-1.5">
            <Line
              label={
                fromSprintStart
                  ? t("cashFlow.opening", { date: formatDate(openingCash.on) })
                  : t("cashFlow.openingOn", { date: formatDate(openingCash.on) })
              }
              value={formatMoneyWhole(openingCash.cents)}
              testId="finance-opening-cash"
            />
            <Line label={t("cashFlow.income")} value={formatMoneyChange(flow.incomeCents)} />
            <Line label={t("cashFlow.expense")} value={formatMoneyChange(-flow.expenseCents)} />
            <Line label={t("cashFlow.investment")} value={formatMoneyChange(-flow.investmentCents)} />
            <div className="border-t border-border" />
            <Line label={t("cashFlow.now")} value={formatMoneyWhole(cash)} strong testId="finance-cash-now" />
          </dl>
          {!openingCash.stored && <p className="text-xs text-muted-foreground">{tCash("notSet")}</p>}
          {canEditFinance(role) && (
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => setEditing(true)}
              data-testid="opening-cash-edit"
            >
              {tCash(openingCash.stored ? "correctButton" : "setButton")}
            </Button>
          )}
          {editing && (
            <OpeningCashDrawer
              open
              onOpenChange={setEditing}
              mode={openingCash.stored ? "correct" : "set"}
              current={openingCash.stored ? { cents: openingCash.cents, on: openingCash.on } : null}
              today={day}
              onSaved={(value, onServer) => {
                setSavedOpening(value);
                toast.success(tCash(onServer ? "saved" : "savedDemo"), {
                  description: tCash("value", {
                    amount: formatMoney(value.cents),
                    date: formatDate(value.on),
                  }),
                });
                if (onServer) router.refresh();
              }}
            />
          )}
        </Card>

        {missing.length > 0 && (
          <Card className="gap-3 p-4 text-sm" data-testid="finance-receipts">
            <CardLabel>{t("receipts.label")}</CardLabel>
            <p>{t("receipts.missing", { count: missing.length })}</p>
            <ul className="flex flex-col gap-1 text-muted-foreground">
              {missing.map((e) => (
                <li key={e.id} className="flex justify-between gap-3">
                  <span>
                    {formatDate(e.date).slice(0, 5)} · {e.description[locale]}
                  </span>
                  <span className="tabular-nums">{formatMoney(e.amountCents)}</span>
                </li>
              ))}
            </ul>
            <Button variant="outline" size="sm" className="self-start" onClick={onShowMissingReceipts}>
              {t("receipts.show")}
            </Button>
          </Card>
        )}
      </div>
    </div>
  );
}
