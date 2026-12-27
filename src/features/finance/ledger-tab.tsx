"use client";

import { useLocale, useTranslations } from "next-intl";
import { Paperclip, Pencil, RotateCcw, Scale } from "lucide-react";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { StatusChip } from "@/components/blocks/status-chip";
import type { CityFilter } from "@/components/shell/city-filter";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { LedgerEntry } from "@/demo/finance";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { sumCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { useFinanceData } from "./finance-context";
import { cashEffect, filterLedger, type LedgerTypeFilter } from "./logic";

const typeFilters: readonly LedgerTypeFilter[] = ["all", "income", "expense", "investment"];

interface Props {
  entries: readonly LedgerEntry[];
  /** Ids added in this session, marked "новая". */
  addedIds: ReadonlySet<string>;
  city: CityFilter;
  type: LedgerTypeFilter;
  onTypeChange: (type: LedgerTypeFilter) => void;
  onlyMissing: boolean;
  onOnlyMissingChange: (value: boolean) => void;
  /** Absent for read-only roles. */
  onAdd?: () => void;
  /**
   * Owner and accountant: downloads the rows of the current filters as CSV,
   * built and journalled on the server (in the demo, rows added on this page
   * are not in the file).
   */
  onExport?: () => void;
  onOpenOrder: (orderNumber: string) => void;
  /**
   * Owner: opens the row to change or delete it (B-27). Absent for read-only
   * roles; rows booked by a payment or a payout get no button.
   */
  onEdit?: (entry: LedgerEntry) => void;
  /**
   * Owner with the database (S1e): opens a payment's row for «Возврат клиенту»
   * and «Отменить запись», or a refund's minus line for «Отменить возврат».
   */
  onMoney?: (entry: LedgerEntry) => void;
  /** S1e-2e: «Изменить решение» on a refund whose order still waits for its money. */
  onDecide?: (entry: LedgerEntry) => void;
  /** True for a row that follows a payment or a payout. */
  isLocked?: (entry: LedgerEntry) => boolean;
  /** Owner: attaches or replaces the receipt of an expense or an investment (B-27b). */
  onReceipt?: (entry: LedgerEntry) => void;
  /** With the database: where a stored receipt opens (owner and accountant). */
  receiptHref?: (entry: LedgerEntry) => string;
}

/** Операции: the ledger with type filter, receipts and order links. */
export function LedgerTab({
  entries,
  addedIds,
  city,
  type,
  onTypeChange,
  onlyMissing,
  onOnlyMissingChange,
  onAdd,
  onExport,
  onOpenOrder,
  onEdit,
  isLocked,
  onMoney,
  onDecide,
  onReceipt,
  receiptHref,
}: Props) {
  const t = useTranslations("finance");
  const locale = useLocale();
  const { orders } = useFinanceData();
  const rows = filterLedger(entries, type, city).filter(
    (e) => !onlyMissing || (e.type !== "income" && !e.receipt),
  );

  const columns: Column<LedgerEntry>[] = [
    {
      id: "date",
      header: t("ledger.date"),
      sortValue: (e) => e.date,
      cell: (e) => <span className="whitespace-nowrap tabular-nums">{formatDate(e.date)}</span>,
    },
    {
      id: "description",
      header: t("ledger.description"),
      cell: (e) => (
        <div className="flex min-w-48 flex-col">
          <span className="flex items-start gap-1 font-medium">
            <span>
              {e.description[locale]}
              {addedIds.has(e.id) && (
                <span className="ml-2">
                  <StatusChip tone="green">{t("ledger.newBadge")}</StatusChip>
                </span>
              )}
            </span>
            {onEdit && !isLocked?.(e) && (
              <button
                type="button"
                onClick={() => onEdit(e)}
                aria-label={t("ledger.edit", { name: e.description[locale] })}
                className="-my-2 ml-auto inline-flex size-9 shrink-0 items-center justify-center rounded-md text-ink-soft hover:bg-surface"
                data-testid="ledger-edit"
              >
                <Pencil className="size-4" aria-hidden />
              </button>
            )}
            {onDecide && e.refund?.decision && (
              <button
                type="button"
                onClick={() => onDecide(e)}
                aria-label={t("money.decideButton", { name: e.description[locale] })}
                className="-my-2 ml-auto inline-flex size-9 shrink-0 items-center justify-center rounded-md text-ink-soft hover:bg-surface"
                data-testid="ledger-decide-refund"
              >
                <Scale className="size-4" aria-hidden />
              </button>
            )}
            {onMoney && (e.payment || e.refund?.cancellable) && (
              <button
                type="button"
                onClick={() => onMoney(e)}
                aria-label={t(e.refund ? "money.cancelRefundButton" : "money.refundButton", {
                  name: e.description[locale],
                })}
                className={`-my-2 ${onDecide && e.refund?.decision ? "" : "ml-auto"} inline-flex size-9 shrink-0 items-center justify-center rounded-md text-ink-soft hover:bg-surface`}
                data-testid={e.refund ? "ledger-cancel-refund" : "ledger-money"}
              >
                <RotateCcw className="size-4" aria-hidden />
              </button>
            )}
          </span>
          <span className="text-xs text-muted-foreground">
            {t(`types.${e.type}`)} · {t(`categories.${e.category}`)}
          </span>
        </div>
      ),
    },
    {
      id: "method",
      header: t("ledger.method"),
      cell: (e) => t(`methods.${e.method}`),
    },
    {
      id: "amount",
      header: t("ledger.amount"),
      align: "right",
      sortValue: (e) => cashEffect(e),
      cell: (e) => (
        <span
          className={cn(
            "font-semibold whitespace-nowrap",
            e.type === "income" && e.amountCents >= 0 ? "text-success" : "text-ink",
          )}
        >
          {/* A refund's minus line (S1) is income below zero. */}
          {e.type === "income" && e.amountCents >= 0 ? "+" : "−"}
          {formatMoney(Math.abs(e.amountCents))}
        </span>
      ),
    },
    {
      id: "order",
      header: t("ledger.order"),
      cell: (e) => {
        if (!e.orderNumber) return <span className="text-muted-foreground">—</span>;
        if (!orders.some((o) => o.number === e.orderNumber)) return e.orderNumber;
        return (
          <button
            type="button"
            className="text-primary underline-offset-4 hover:underline"
            onClick={() => onOpenOrder(e.orderNumber!)}
            aria-label={t("ledger.openOrder", { number: e.orderNumber })}
          >
            {e.orderNumber}
          </button>
        );
      },
    },
    {
      id: "receipt",
      header: t("ledger.receipt"),
      cell: (e) => {
        if (e.type === "income" && !e.receipt) return <span className="text-muted-foreground">—</span>;
        const mark = e.receipt ? (
          <Paperclip className="size-4 text-ink-soft" aria-hidden />
        ) : (
          <StatusChip tone="amber">{t("ledger.receiptMissing")}</StatusChip>
        );
        const name = e.description[locale];
        if (onReceipt && e.type !== "income")
          return (
            <button
              type="button"
              onClick={() => onReceipt(e)}
              aria-label={t(e.receipt ? "ledger.receiptManage" : "ledger.receiptAdd", { name })}
              className="-my-2 inline-flex min-h-9 min-w-9 items-center justify-center rounded-md hover:bg-surface"
              data-testid="ledger-receipt"
            >
              {mark}
            </button>
          );
        if (e.receipt && receiptHref)
          return (
            <a
              href={receiptHref(e)}
              target="_blank"
              rel="noopener"
              aria-label={t("ledger.receiptOpen", { name })}
              className="-my-2 inline-flex size-9 items-center justify-center rounded-md hover:bg-surface"
            >
              {mark}
            </a>
          );
        return e.receipt ? (
          <Paperclip className="size-4 text-ink-soft" aria-label={t("ledger.receiptAttached")} role="img" />
        ) : (
          mark
        );
      },
    },
  ];

  return (
    <Card className="gap-3 p-4" data-testid="finance-ledger">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div role="group" aria-label={t("typeFilter.label")} className="flex gap-1 overflow-x-auto text-sm">
          {typeFilters.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={type === f}
              onClick={() => onTypeChange(f)}
              className={cn(
                "min-h-9 rounded-full px-3 whitespace-nowrap",
                type === f ? "bg-ink font-semibold text-white" : "text-ink-soft hover:bg-surface",
              )}
            >
              {t(`typeFilter.${f}`)}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex min-h-9 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={onlyMissing}
              onChange={(e) => onOnlyMissingChange(e.target.checked)}
              className="size-4"
            />
            {t("ledger.onlyMissing")}
          </label>
          {onExport && (
            <Button size="sm" variant="outline" onClick={() => onExport()} disabled={rows.length === 0}>
              {t("ledger.export")}
            </Button>
          )}
          {onAdd && (
            <Button size="sm" onClick={onAdd}>
              {t("ledger.add")}
            </Button>
          )}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("ledger.nothing")}</p>
      ) : (
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(e) => e.id}
          totals={{
            description: t("ledger.total", { count: rows.length }),
            amount: formatMoneySigned(sumCents(rows.map(cashEffect))),
          }}
          footnote={t("ledger.footnote")}
        />
      )}
    </Card>
  );
}

function formatMoneySigned(cents: number): string {
  return `${cents < 0 ? "−" : "+"}${formatMoney(Math.abs(cents))}`;
}
