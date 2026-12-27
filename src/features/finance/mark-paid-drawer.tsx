"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { paymentMethods, type Payout, type PaymentMethod } from "@/demo/finance";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { useFinanceData } from "./finance-context";
import type { MarkPaidInput } from "./payouts";

const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";

interface Props {
  payout: Payout | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (payout: Payout, input: MarkPaidInput) => void | Promise<void>;
}

/**
 * «Отметить выплату» (owner only): date, method and proof; the amount is the accrual, not editable.
 * The form's state lives with the payout it is for (keyed by id): a refused or failed save keeps
 * the day and method the owner picked (B-47 review), and another payout starts from today, Pix.
 */
export function MarkPaidDrawer({ payout, onOpenChange, onConfirm }: Props) {
  const t = useTranslations("finance");
  const { people, onServer } = useFinanceData();
  const locale = useLocale();
  const person = payout && people.find((p) => p.id === payout.personId)?.displayName[locale];

  return (
    <Drawer
      open={payout !== null}
      onOpenChange={onOpenChange}
      title={t("payouts.markTitle", { person: person ?? "" })}
      description={t(onServer ? "payouts.server.markDescription" : "payouts.markDescription")}
    >
      {payout && (
        <MarkPaidForm
          key={payout.id}
          payout={payout}
          onCancel={() => onOpenChange(false)}
          onConfirm={onConfirm}
        />
      )}
    </Drawer>
  );
}

function MarkPaidForm({
  payout,
  onCancel,
  onConfirm,
}: {
  payout: Payout;
  onCancel: () => void;
  onConfirm: Props["onConfirm"];
}) {
  const t = useTranslations("finance");
  const { calendar, onServer } = useFinanceData();
  const [busy, setBusy] = useState(false);
  const { today } = calendar;
  const [paidOn, setPaidOn] = useState(today);
  const [method, setMethod] = useState<PaymentMethod>("pix");
  const [fileName, setFileName] = useState<string | null>(null);

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="mark-paid-form"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        void Promise.resolve(onConfirm(payout, { paidOn, method, proof: fileName !== null })).finally(() =>
          setBusy(false),
        );
      }}
    >
      <dl className="flex flex-col gap-1.5 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{t("payouts.period")}</dt>
          <dd>
            {formatDate(payout.period.from)} – {formatDate(payout.period.to)}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{t("payouts.accrued")}</dt>
          <dd className="font-bold tabular-nums">{formatMoney(payout.accruedCents)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{t("payouts.dueDate")}</dt>
          <dd>{formatDate(payout.dueDate)}</dd>
        </div>
      </dl>
      {paidOn < payout.period.to && (
        <p className="rounded-md bg-warning-soft p-2 text-sm" data-testid="mark-paid-early">
          {t("payouts.earlyWarning", { date: formatDate(payout.period.to) })}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-sm">
          {t("payouts.paidOnLabel")}
          <input
            type="date"
            value={paidOn}
            max={today}
            onChange={(e) => setPaidOn(e.target.value || today)}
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
      {!onServer && (
        <label className="flex flex-col gap-1 text-sm">
          {t("payouts.proofLabel")}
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
      )}
      <div className="flex gap-2">
        <Button type="submit" size="touch" className="flex-1" disabled={busy}>
          {t("payouts.confirm", { amount: formatMoney(payout.accruedCents) })}
        </Button>
        <Button type="button" variant="outline" size="touch" onClick={onCancel}>
          {t("add.cancel")}
        </Button>
      </div>
    </form>
  );
}
