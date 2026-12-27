"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { amountField, NOTE_MAX } from "@/features/finance/ledger-entry";
import {
  manualPaymentMethods,
  parseManualPayment,
  type ManualPaymentDraft,
  type ManualPaymentErrors,
} from "@/features/finance/manual-payment";
import { formatMoney } from "@/lib/format";
import type { OrderPaymentState } from "./data";
import { recordOrderPaymentAction, type OrderPaymentResult } from "./payment-actions";

const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";

export interface RecordedPayment {
  cents: number;
  /** The order's state after it, as the server says (the demo works it out). */
  orderStatus: "job_scheduled" | "partially_paid" | "paid";
  /** The rest of an order marked paid by hand (B-42e): it was paid before this payment. */
  late?: boolean;
}

interface Props {
  orderNumber: string;
  state: OrderPaymentState;
  /** São Paulo day, YYYY-MM-DD. */
  today: string;
  onServer: boolean;
  onClose: () => void;
  onDone: (payment: RecordedPayment, onServer: boolean) => void;
}

/**
 * «Оплата получена» (B-27c-b): cash, card on the terminal or a bank transfer
 * the order received. With the database the server checks again, withdraws
 * the open Pix QR and books the payment; in the demo it stays on this page.
 * Mount it with a `key` per order, so the form starts from that order.
 */
export function PaymentSheet({ orderNumber, state, today, onServer, onClose, onDone }: Props) {
  const t = useTranslations("orders");
  const [draft, setDraft] = useState<ManualPaymentDraft>({
    method: "cash",
    amount: amountField(state.dueCents),
    date: today,
    note: "",
  });
  const [errors, setErrors] = useState<ManualPaymentErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<ManualPaymentDraft>) => setDraft((prev) => ({ ...prev, ...patch }));

  const save = async () => {
    setFailure(null);
    const parsed = parseManualPayment(draft, today, state.dueCents);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    const { cents } = parsed.value;
    if (!onServer) {
      const covered = state.confirmedCents + cents >= state.finalCents;
      onDone(
        {
          cents,
          orderStatus:
            state.stage === "advance"
              ? "job_scheduled"
              : state.stage === "late" || covered
                ? "paid"
                : "partially_paid",
          late: state.stage === "late",
        },
        false,
      );
      return;
    }
    setBusy(true);
    let result: OrderPaymentResult;
    try {
      result = await recordOrderPaymentAction(state.orderId, draft, state.dueCents);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "ok")
      onDone({ cents, orderStatus: result.orderStatus, late: state.stage === "late" }, true);
    else if (result.status === "invalid") setErrors(result.errors);
    else setFailure(t(`payment.status.${result.status}`));
  };

  const error = (field: keyof ManualPaymentErrors) =>
    errors[field] && <span className="text-xs text-destructive">{t(`payment.errors.${errors[field]}`)}</span>;

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("payment.title", { number: orderNumber })}
      description={t(
        state.stage === "advance"
          ? "payment.descriptionAdvance"
          : state.stage === "late"
            ? "payment.descriptionLate"
            : "payment.descriptionDue",
      )}
    >
      <form
        className="flex flex-col gap-4"
        data-testid="payment-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className="text-sm" data-testid="payment-due">
          {t("payment.due", {
            due: formatMoney(state.dueCents),
            paid: formatMoney(state.confirmedCents),
            total: formatMoney(state.finalCents),
          })}
        </p>
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="mb-1">{t("payment.method")}</legend>
          <div className="flex flex-wrap gap-2">
            {manualPaymentMethods.map((m) => (
              <label
                key={m}
                className="flex min-h-11 items-center gap-2 rounded-md border border-input px-3 has-[:checked]:border-primary"
              >
                <input
                  type="radio"
                  name="payment-method"
                  value={m}
                  checked={draft.method === m}
                  onChange={() => set({ method: m })}
                />
                {t(`payment.methods.${m}`)}
              </label>
            ))}
          </div>
          {error("method")}
        </fieldset>
        <label className="flex flex-col gap-1 text-sm">
          {t("payment.amount")}
          <input
            value={draft.amount}
            onChange={(e) => set({ amount: e.target.value })}
            inputMode="decimal"
            aria-invalid={errors.amount !== undefined}
            className={fieldClass}
          />
          {error("amount")}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("payment.date")}
          <input
            type="date"
            value={draft.date}
            max={today}
            onChange={(e) => set({ date: e.target.value })}
            aria-invalid={errors.date !== undefined}
            className={fieldClass}
          />
          {error("date")}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("payment.note")}
          <input
            value={draft.note}
            onChange={(e) => set({ note: e.target.value })}
            placeholder={t("payment.notePlaceholder")}
            maxLength={NOTE_MAX}
            className={fieldClass}
          />
          {error("note")}
        </label>
        {state.stage === "due" && onServer && (
          <p className="text-xs text-muted-foreground">{t("payment.pixNote")}</p>
        )}
        {failure && (
          <p className="text-sm text-destructive" role="alert">
            {failure}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="touch" className="flex-1" disabled={busy}>
            {t("payment.save")}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
            {t("payment.cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
