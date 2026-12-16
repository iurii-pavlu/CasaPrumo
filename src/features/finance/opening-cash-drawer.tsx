"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import {
  openingCashField,
  parseOpeningCashDraft,
  REASON_MAX,
  type OpeningCashErrors,
  type OpeningCashMode,
  type OpeningCashValue,
} from "./opening-cash";
import { saveOpeningCashAction, type OpeningCashActionResult } from "./opening-cash-actions";

const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: OpeningCashMode;
  /** The value in force; null while none was set. */
  current: OpeningCashValue | null;
  today: string;
  /** The saved value; `onServer` is false in the demo, where it stays on this page. */
  onSaved: (value: OpeningCashValue, onServer: boolean) => void;
}

/**
 * «Начальная касса» (B-06d): the owner types the balance and its day, reads
 * the summary and confirms; a correction also asks why. The server checks
 * everything again and journals the change.
 */
export function OpeningCashDrawer({ open, onOpenChange, mode, current, today, onSaved }: Props) {
  const t = useTranslations("finance.openingCash");
  const [amount, setAmount] = useState(current ? openingCashField(current.cents) : "");
  const [on, setOn] = useState(current?.on ?? today);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<OpeningCashErrors>({});
  const [review, setReview] = useState<OpeningCashValue | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    setReview(null);
    setErrors({});
    setFailure(null);
    onOpenChange(false);
  };

  const check = (e: React.FormEvent) => {
    e.preventDefault();
    setFailure(null);
    const parsed = parseOpeningCashDraft({ amount, on, reason }, today, mode);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    if (current && parsed.value.cents === current.cents && parsed.value.on === current.on) {
      setFailure(t("status.unchanged"));
      return;
    }
    setErrors({});
    setReview(parsed.value);
  };

  const answer = (result: OpeningCashActionResult, value: OpeningCashValue) => {
    if (result.status === "ok") {
      onSaved(result.value, true);
      close();
    } else if (result.status === "demo") {
      onSaved(value, false);
      close();
    } else if (result.status === "invalid") {
      setErrors(result.errors);
      setReview(null);
    } else {
      setFailure(t(`status.${result.status}`));
      setReview(null);
    }
  };

  const confirm = async () => {
    if (!review) return;
    setBusy(true);
    try {
      answer(await saveOpeningCashAction(mode, { amount, on, reason }, true, current), review);
    } catch {
      setFailure(t("status.error"));
      setReview(null);
    } finally {
      setBusy(false);
    }
  };

  const describe = (v: OpeningCashValue) =>
    t("value", { amount: formatMoney(v.cents), date: formatDate(v.on) });

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={t(mode === "set" ? "setTitle" : "correctTitle")}
      description={t(mode === "set" ? "setDescription" : "correctDescription")}
    >
      {review ? (
        <div className="flex flex-col gap-3 text-sm" data-testid="opening-cash-review">
          <p className="font-semibold">{t("reviewTitle")}</p>
          {current && (
            <p className="text-muted-foreground">{t("reviewBefore", { value: describe(current) })}</p>
          )}
          <p>{t("reviewAfter", { value: describe(review) })}</p>
          {mode === "correct" && (
            <p className="text-muted-foreground">{t("reviewReason", { reason: reason.trim() })}</p>
          )}
          <p className="text-xs text-muted-foreground">{t("reviewNote")}</p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="min-h-11 flex-1"
              onClick={() => setReview(null)}
              disabled={busy}
            >
              {t("back")}
            </Button>
            <Button
              className="min-h-11 flex-1"
              onClick={confirm}
              disabled={busy}
              data-testid="opening-cash-confirm"
            >
              {t("confirm")}
            </Button>
          </div>
        </div>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={check} noValidate data-testid="opening-cash-form">
          <label className="flex flex-col gap-1 text-sm">
            {t("amount")}
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={t("amountPlaceholder")}
              aria-invalid={errors.amount !== undefined}
              className={fieldClass}
            />
            {errors.amount && (
              <span className="text-xs text-destructive">{t(`errors.${errors.amount}`)}</span>
            )}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t("on")}
            <input
              type="date"
              value={on}
              max={today}
              onChange={(e) => setOn(e.target.value)}
              aria-invalid={errors.on !== undefined}
              className={fieldClass}
            />
            <span className="text-xs text-muted-foreground">{t("onHint")}</span>
            {errors.on && <span className="text-xs text-destructive">{t(`errors.${errors.on}`)}</span>}
          </label>
          {mode === "correct" && (
            <label className="flex flex-col gap-1 text-sm">
              {t("reason")}
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={REASON_MAX}
                rows={3}
                aria-invalid={errors.reason !== undefined}
                className="rounded-md border border-input bg-card p-2 text-base"
              />
              {errors.reason && <span className="text-xs text-destructive">{t("errors.reason")}</span>}
            </label>
          )}
          {failure && (
            <p className="text-sm text-destructive" role="alert">
              {failure}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="min-h-11 flex-1" onClick={close}>
              {t("cancel")}
            </Button>
            <Button type="submit" className="min-h-11 flex-1">
              {t("next")}
            </Button>
          </div>
        </form>
      )}
    </Drawer>
  );
}
