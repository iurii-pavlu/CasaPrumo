"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { company } from "@/demo/company";
import {
  ledgerCategories,
  paymentMethods,
  type LedgerCategory,
  type LedgerEntry,
  type LedgerType,
  type PaymentMethod,
} from "@/demo/finance";
import { useFinanceData } from "./finance-context";
import { parseAmountInput } from "./logic";

const types: readonly LedgerType[] = ["expense", "income", "investment"];

/** Payouts are booked from the Выплаты tab only, so a period is never paid twice. */
const manualCategories = (type: LedgerType): readonly LedgerCategory[] =>
  ledgerCategories[type].filter((c) => c !== "payouts");
const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (entry: Omit<LedgerEntry, "id">) => void;
}

/** "+ Операция" sheet: the entry stays on this screen only (Phase A). */
export function AddEntryDrawer({ open, onOpenChange, onAdd }: Props) {
  const t = useTranslations("finance");
  const { clients, orders } = useFinanceData();
  const [type, setType] = useState<LedgerType>("expense");
  const [category, setCategory] = useState<LedgerCategory>(ledgerCategories.expense[0]);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(company.today);
  const [method, setMethod] = useState<PaymentMethod>("pix");
  const [orderNumber, setOrderNumber] = useState("");
  const [note, setNote] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [showError, setShowError] = useState(false);
  const cents = parseAmountInput(amount);

  const reset = () => {
    setType("expense");
    setCategory(ledgerCategories.expense[0]);
    setAmount("");
    setDate(company.today);
    setMethod("pix");
    setOrderNumber("");
    setNote("");
    setFileName(null);
    setShowError(false);
  };

  const changeType = (next: LedgerType) => {
    setType(next);
    setCategory(ledgerCategories[next][0]);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (cents === null) {
      setShowError(true);
      return;
    }
    const order = orders.find((o) => o.number === orderNumber);
    const fallback = t(`categories.${category}`);
    onAdd({
      date,
      type,
      category,
      amountCents: cents,
      method,
      description: { ru: note.trim() || fallback, "pt-BR": note.trim() || fallback },
      orderNumber: order?.number,
      cityId: order?.cityId,
      receipt: fileName !== null,
    });
    reset();
    onOpenChange(false);
  };

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      title={t("add.title")}
      description={t("add.description")}
    >
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="add-entry-form">
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="mb-1">{t("add.type")}</legend>
          <div className="flex gap-1">
            {types.map((x) => (
              <label
                key={x}
                className="flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-md border border-input px-2 has-checked:border-ink has-checked:bg-ink has-checked:text-white"
              >
                <input
                  type="radio"
                  name="entry-type"
                  value={x}
                  checked={type === x}
                  onChange={() => changeType(x)}
                  className="sr-only"
                />
                {t(`types.${x}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex flex-col gap-1 text-sm">
          {t("add.category")}
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as LedgerCategory)}
            className={fieldClass}
          >
            {manualCategories(type).map((c) => (
              <option key={c} value={c}>
                {t(`categories.${c}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("add.amount")}
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={t("add.amountPlaceholder")}
            aria-invalid={showError && cents === null}
            aria-describedby={showError && cents === null ? "amount-error" : undefined}
            className={fieldClass}
          />
          {showError && cents === null && (
            <span id="amount-error" className="text-destructive">
              {t("add.amountInvalid")}
            </span>
          )}
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-sm">
            {t("add.date")}
            <input
              type="date"
              value={date}
              max={company.today}
              onChange={(e) => setDate(e.target.value || company.today)}
              className={fieldClass}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t("add.method")}
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value as PaymentMethod)}
              className={fieldClass}
            >
              {paymentMethods.map((m) => (
                <option key={m} value={m}>
                  {t(`methods.${m}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          {t("add.order")}
          <select value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} className={fieldClass}>
            <option value="">{t("add.noOrder")}</option>
            {orders.map((o) => (
              <option key={o.number} value={o.number}>
                {o.number} · {clients.find((c) => c.id === o.clientId)?.firstName}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("add.note")}
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("add.notePlaceholder")}
            className={fieldClass}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("add.receipt")}
          <input
            type="file"
            accept="image/*,application/pdf"
            onChange={(e) => setFileName(e.target.files?.[0]?.name ?? null)}
            className="text-sm"
          />
          <span className="text-xs text-muted-foreground">
            {fileName ? t("add.receiptChosen", { name: fileName }) : t("add.receiptHint")}
          </span>
        </label>
        <div className="flex gap-2">
          <Button type="submit" size="touch" className="flex-1">
            {t("add.save")}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={() => onOpenChange(false)}>
            {t("add.cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
