"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import type { LedgerEntry, LedgerPayment, LedgerRefund } from "@/demo/finance";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { amountField } from "./ledger-entry";
import { RefundPreviewBox } from "./refund-preview-box";
import { parseOpeningCashAmount } from "./opening-cash";
import {
  cancelRefundAction,
  recordRefundAction,
  reversePaymentAction,
  type MoneyActionResult,
} from "./refund-actions";
import { refusalReasons } from "@/demo/orders-board";
import {
  allowedActions,
  fittingAction,
  parseReason,
  parseRefund,
  REASON_MAX,
  reducedAmount,
  refundMethods,
  type RefundDraft,
  type RefundErrors,
  type RefundTarget,
} from "./refund-form";

const ORDER_STATUSES = ["job_scheduled", "awaiting_payment", "partially_paid", "paid", "lost"] as const;

const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";

/** The toast for a saved action, with the order's new state when the server names one. */
function useOutcome() {
  const t = useTranslations("finance.money");
  const router = useRouter();
  return (done: "refund" | "reverse" | "cancel", result: MoneyActionResult, onClose: () => void) => {
    if (result.status === "ok") {
      const status = ORDER_STATUSES.find((s) => s === result.orderStatus);
      toast(
        t(`done.${done}`),
        result.orderNumber && status
          ? { description: t("orderNow", { number: result.orderNumber, status: t(`orderStatus.${status}`) }) }
          : undefined,
      );
      // «Отменить возврат» asked the bank again about the Pix's own refunds (S1d-2).
      const clash = result.clash;
      if (clash && clash.booked > 0) toast(t("clashBooked", { amount: formatMoney(clash.bookedCents) }));
      if (clash && clash.stillWaiting > 0) toast(t(clash.bankAnswered ? "clashWaits" : "clashNoAnswer"));
      onClose();
      router.refresh();
      return true;
    }
    toast.error(t(`status.${result.status}`));
    return false;
  };
}

function ReasonField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (v: string) => void;
  error: boolean;
}) {
  const t = useTranslations("finance.money");
  return (
    <label className="flex flex-col gap-1 text-sm">
      {t("reason")}
      <textarea
        className="min-h-20 rounded-md border border-input bg-card p-2 text-base"
        value={value}
        maxLength={REASON_MAX}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className={error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {error ? t("errors.reason") : t("reasonHint")}
      </span>
    </label>
  );
}

/**
 * S1e, the owner with the database: a payment's income row opens this drawer.
 * «Возврат клиенту» records money given back (`recordRefund`); «Отменить
 * запись» cancels a payment recorded by mistake (`reversePayment`). Mount it
 * with a `key` per row.
 */
export function PaymentMoneyDrawer({
  entry,
  payment,
  today,
  onClose,
}: {
  entry: LedgerEntry;
  payment: LedgerPayment;
  today: string;
  onClose: () => void;
}) {
  const t = useTranslations("finance.money");
  const [tab, setTab] = useState<"refund" | "reverse">("refund");
  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("title", { amount: formatMoney(payment.amountCents), date: formatDate(entry.date) })}
      description={t(tab === "refund" ? "refundDescription" : "reverseDescription")}
    >
      <div
        role="tablist"
        aria-label={t("title", { amount: formatMoney(payment.amountCents), date: formatDate(entry.date) })}
        className="mb-3 flex gap-1 text-sm"
      >
        {(["refund", "reverse"] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={
              tab === id
                ? "min-h-11 flex-1 rounded-md bg-primary px-3 font-medium text-primary-foreground"
                : "min-h-11 flex-1 rounded-md border border-input px-3"
            }
          >
            {t(id === "refund" ? "tabRefund" : "tabReverse")}
          </button>
        ))}
      </div>
      {tab === "refund" ? (
        payment.refundableCents === 0 ? (
          // Everything this payment brought is back already: a form here could only fail.
          <p className="rounded-md bg-surface p-2 text-sm" data-testid="refund-nothing-left">
            {t("nothingLeft")}
          </p>
        ) : (
          <RefundForm payment={payment} cameByPix={entry.method === "pix"} today={today} onClose={onClose} />
        )
      ) : (
        <ReverseForm payment={payment} fromInbox={entry.method === "pix"} onClose={onClose} />
      )}
    </Drawer>
  );
}

function RefundForm({
  payment,
  cameByPix,
  today,
  onClose,
}: {
  payment: LedgerPayment;
  /** The payment came by Pix: a «Devolver» in the bank app is the bank's record, never typed here. */
  cameByPix: boolean;
  today: string;
  onClose: () => void;
}) {
  const t = useTranslations("finance.money");
  const outcome = useOutcome();
  const tOrders = useTranslations("orders");
  const target: RefundTarget = {
    refundableCents: payment.refundableCents,
    paidOn: payment.paidOn,
    onOrder: payment.onOrder,
    surplusCents: payment.surplusCents,
    orderReceivedCents: payment.orderReceivedCents,
    orderFinalCents: payment.orderFinalCents,
  };
  const [draft, setDraft] = useState<RefundDraft>({
    amount: amountField(payment.refundableCents),
    method: payment.onOrder ? "cash" : "pix",
    date: today,
    reason: "",
    action: fittingAction(target, payment.refundableCents, "await_payment"),
    lostReason: "",
  });
  const [errors, setErrors] = useState<RefundErrors>({});
  const [busy, setBusy] = useState(false);
  // The order's choices follow the amount: «ничего» only while the order keeps its amount,
  // «закрыть» only once all of its money goes back; a choice that still fits stays.
  // The owner's own choice is kept apart from the one that applies now, so a half-typed amount
  // ("", "50,") never drops it: it comes back as soon as it fits the amount again.
  const [chosen, setChosen] = useState<string>(draft.action);
  const [previewReady, setPreviewReady] = useState(false);
  const set = (patch: Partial<RefundDraft>) => {
    const wanted = patch.action ?? chosen;
    if (patch.action) setChosen(patch.action);
    setDraft((prev) => {
      const next = { ...prev, ...patch };
      return { ...next, action: fittingAction(target, parseOpeningCashAmount(next.amount), wanted) };
    });
  };
  const cents = parseOpeningCashAmount(draft.amount);
  const choices = allowedActions(target, cents);
  const lower = cents !== null && cents > 0 ? reducedAmount(target, cents) : null;
  const hintOf = (action: string) =>
    action === "none"
      ? t("actionNoneHint")
      : action === "reduce_amount"
        ? t("actionReduceHint", { amount: formatMoney(lower ?? 0) })
        : action === "close_order"
          ? t("actionCloseHint")
          : t("actionAwaitHint");

  const save = async () => {
    const parsed = parseRefund(draft, today, target);
    if (!parsed.ok) return setErrors(parsed.errors);
    setErrors({});
    setBusy(true);
    let result: MoneyActionResult;
    try {
      result = await recordRefundAction(payment.id, target, draft, today);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "invalid") return setErrors(result.errors);
    outcome("refund", result, onClose);
  };

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="refund-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t("holds", { amount: formatMoney(payment.refundableCents) })}
      </p>
      {payment.bankRefundedCents > 0 && (
        // What the bank has already booked is not typed again (S1d).
        <p className="rounded-md bg-surface p-2 text-sm" data-testid="refund-bank-booked">
          {t("bankBooked", { amount: formatMoney(payment.bankRefundedCents) })}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-sm">
          {t("amount")}
          <input
            inputMode="decimal"
            value={draft.amount}
            onChange={(e) => set({ amount: e.target.value })}
            className={fieldClass}
          />
          {errors.amount && <span className="text-xs text-destructive">{t(`errors.${errors.amount}`)}</span>}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("date")}
          <input
            type="date"
            value={draft.date}
            min={payment.paidOn}
            max={today}
            onChange={(e) => set({ date: e.target.value })}
            className={fieldClass}
          />
          {errors.date && <span className="text-xs text-destructive">{t(`errors.${errors.date}`)}</span>}
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        {t("method")}
        <select value={draft.method} onChange={(e) => set({ method: e.target.value })} className={fieldClass}>
          {refundMethods.map((m) => (
            <option key={m} value={m}>
              {m === "pix" ? t("methodPixOption") : t(`methods.${m}`)}
            </option>
          ))}
        </select>
      </label>
      {(cameByPix || draft.method === "pix") && (
        // A devolução made with «Devolver» in the bank app comes from the bank's record (S1d):
        // typed here too, the same money would count twice.
        <p className="rounded-md bg-warning-soft p-2 text-sm" data-testid="refund-pix-warning">
          {t("pixWarning")}
        </p>
      )}
      <fieldset className="flex flex-col gap-1 text-sm">
        <legend className="mb-1">{t("action")}</legend>
        {payment.onOrder ? (
          choices.length === 1 ? (
            <p className="rounded-md bg-surface p-2" data-testid="refund-action">
              <span className="font-medium">{t(`actions.${choices[0]!}`)}</span>
              <br />
              <span className="text-xs text-muted-foreground">{hintOf(choices[0]!)}</span>
            </p>
          ) : (
            <div className="flex flex-col gap-1" data-testid="refund-action">
              {choices.map((action) => (
                <label key={action} className="flex min-h-11 items-start gap-2.5 rounded-md bg-surface p-2">
                  <input
                    type="radio"
                    name="refund-action"
                    value={action}
                    checked={draft.action === action}
                    onChange={() => set({ action })}
                    className="mt-1 size-4 accent-primary"
                  />
                  <span>
                    <span className="font-medium">{t(`actions.${action}`)}</span>
                    {draft.action === action && (
                      <>
                        <br />
                        <span className="text-xs text-muted-foreground">{hintOf(action)}</span>
                      </>
                    )}
                  </span>
                </label>
              ))}
            </div>
          )
        ) : (
          <p className="rounded-md bg-surface p-2 text-xs text-muted-foreground">{t("actionNoOrder")}</p>
        )}
        {errors.action && <span className="text-xs text-destructive">{t("errors.action")}</span>}
      </fieldset>
      {(draft.action === "reduce_amount" || draft.action === "close_order") && (
        // Such a refund is not cancelled later (`NOT_CANCELLABLE`): the owner reads that first.
        <p className="rounded-md bg-warning-soft p-2 text-sm" data-testid="refund-irreversible">
          {t("irreversible")}
        </p>
      )}
      {(draft.action === "reduce_amount" || draft.action === "close_order") && (
        <RefundPreviewBox
          paymentId={payment.id}
          target={target}
          draft={draft}
          today={today}
          onReady={setPreviewReady}
        />
      )}
      {draft.action === "close_order" && (
        <label className="flex flex-col gap-1 text-sm">
          {t("lostReason")}
          <select
            value={draft.lostReason}
            onChange={(e) => set({ lostReason: e.target.value })}
            className={fieldClass}
            data-testid="refund-lost-reason"
          >
            <option value="" disabled>
              —
            </option>
            {refusalReasons.map((r) => (
              <option key={r} value={r}>
                {tOrders(`refusal.${r}`)}
              </option>
            ))}
          </select>
          {errors.lostReason && <span className="text-xs text-destructive">{t("errors.lostReason")}</span>}
        </label>
      )}
      <ReasonField
        value={draft.reason}
        onChange={(reason) => set({ reason })}
        error={errors.reason !== undefined}
      />
      <div className="flex gap-2">
        <Button
          type="submit"
          size="touch"
          className="flex-1"
          // A discount or a close is confirmed only once its shares are shown for what is typed.
          disabled={
            busy || ((draft.action === "reduce_amount" || draft.action === "close_order") && !previewReady)
          }
        >
          {t("confirmRefund", { amount: formatMoney(cents !== null && cents > 0 ? cents : 0) })}
        </Button>
        <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}

function ReverseForm({
  payment,
  fromInbox,
  onClose,
}: {
  payment: LedgerPayment;
  /** A Pix the owner matched from «Pix без заказа»: it goes back there. */
  fromInbox: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("finance.money");
  const outcome = useOutcome();
  const [reason, setReason] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!payment.reversible)
    return (
      <p className="rounded-md bg-warning-soft p-2 text-sm" data-testid="reverse-not-allowed">
        {t(`reverseNotAllowed.${payment.reverseBlockedBy ?? "has_refunds"}`)}
      </p>
    );

  const save = async () => {
    const clean = parseReason(reason);
    if (clean === null) return setError(true);
    setError(false);
    setBusy(true);
    let result: MoneyActionResult;
    try {
      result = await reversePaymentAction(payment.id, payment.amountCents, clean);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "invalid") return setError(true);
    outcome("reverse", result, onClose);
  };

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="reverse-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {fromInbox && <p className="rounded-md bg-surface p-2 text-sm">{t("reverseInbox")}</p>}
      <ReasonField value={reason} onChange={setReason} error={error} />
      <div className="flex gap-2">
        <Button type="submit" size="touch" variant="destructive" className="flex-1" disabled={busy}>
          {t("confirmReverse", { amount: formatMoney(payment.amountCents) })}
        </Button>
        <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}

/** S1e, the owner with the database: «Отменить возврат» on a refund's minus line. */
export function CancelRefundDrawer({ refund, onClose }: { refund: LedgerRefund; onClose: () => void }) {
  const t = useTranslations("finance.money");
  const locale = useLocale();
  const outcome = useOutcome();
  const [reason, setReason] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const clean = parseReason(reason);
    if (clean === null) return setError(true);
    setError(false);
    setBusy(true);
    let result: MoneyActionResult;
    try {
      result = await cancelRefundAction(refund.id, refund.amountCents, clean);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "invalid") return setError(true);
    outcome("cancel", result, onClose);
  };

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("titleRefund", { amount: formatMoney(refund.amountCents) })}
      description={t(refund.onOrder ? "cancelDescription" : "cancelDescriptionInbox")}
    >
      <form
        lang={locale}
        className="flex flex-col gap-3"
        data-testid="cancel-refund-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <ReasonField value={reason} onChange={setReason} error={error} />
        <div className="flex gap-2">
          <Button type="submit" size="touch" variant="destructive" className="flex-1" disabled={busy}>
            {t("confirmCancel", { amount: formatMoney(refund.amountCents) })}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
