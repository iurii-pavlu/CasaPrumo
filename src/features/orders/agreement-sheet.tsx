"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { amountField } from "@/features/finance/ledger-entry";
import { parseAmountInput } from "@/features/finance/logic";
import { formatMoney } from "@/lib/format";
import { REASON_MAX, TEAM_MAX, type AgreementErrors } from "./agreement-form";
import { agreeOrderAction, changeAmountAction, type AgreementResult } from "./agreement-actions";
import { draftOf, initialFields, needsReason, type AgreementFields } from "./agreement-ui";
import type { OrderAgreement, VisitPerson } from "./data";

const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2 text-base";

interface AgreementProps {
  orderNumber: string;
  agreement: OrderAgreement;
  people: readonly VisitPerson[];
  /** São Paulo day, YYYY-MM-DD. */
  today: string;
  /**
   * The owner sets any amount; a manager agrees at the sent quote's total only, and an order
   * with no sent quote is the owner's (owner's decision of 22/12/2026, checked by the server).
   */
  ownerAmount: boolean;
  onClose: () => void;
  onDone: () => void;
}

/** The server's refusal as a sentence above the buttons. */
function useFailure() {
  const t = useTranslations("orders.agreement");
  return (result: AgreementResult, orderNumber: string): string | null =>
    result.status === "ok" || result.status === "invalid"
      ? null
      : t(`status.${result.status}`, { number: orderNumber });
}

/**
 * «Клиент согласился» (B1b): the agreed amount (the sent quote's total unless
 * another one is given with a reason), the installers with their shares and
 * the visit. The server checks everything again (B1a). Mount with a `key` per
 * order, so the form starts from that order.
 */
export function AgreementSheet({
  orderNumber,
  agreement,
  people,
  today,
  ownerAmount,
  onClose,
  onDone,
}: AgreementProps) {
  const t = useTranslations("orders.agreement");
  const failureOf = useFailure();
  const [fields, setFields] = useState<AgreementFields>(() => initialFields(agreement, people, today));
  const [errors, setErrors] = useState<AgreementErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<AgreementFields>) => setFields((prev) => ({ ...prev, ...patch }));
  const setRow = (i: number, patch: Partial<AgreementFields["team"][number]>) =>
    set({ team: fields.team.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const reason = ownerAmount && needsReason(fields, agreement);
  // A manager cannot agree an order with no sent quote: there is no total to agree at.
  const blocked = !ownerAmount && !agreement.quote;

  const save = async () => {
    setFailure(null);
    const built = draftOf(fields, agreement, new Date());
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    let result: AgreementResult;
    try {
      result = await agreeOrderAction(orderNumber, built.draft);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "ok") onDone();
    else if (result.status === "invalid") setErrors(result.errors);
    else setFailure(failureOf(result, orderNumber));
  };

  const error = (field: keyof AgreementErrors) =>
    errors[field] && (
      <span className="text-xs text-destructive" data-testid={`agreement-error-${field}`}>
        {t(`errors.${field}.${errors[field]}` as Parameters<typeof t>[0])}
      </span>
    );
  const unused = people.filter((p) => !fields.team.some((r) => r.userId === p.id));

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("title", { number: orderNumber })}
      description={t("description")}
    >
      <form
        className="flex flex-col gap-4"
        data-testid="agreement-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className="text-sm" data-testid="agreement-quote">
          {agreement.quote ? t("quote", { total: formatMoney(agreement.quote.totalCents) }) : t("noQuote")}
        </p>
        <label className="flex flex-col gap-1 text-sm">
          {t("amount")}
          <input
            name="amount"
            value={fields.amount}
            onChange={(e) => set({ amount: e.target.value })}
            readOnly={!ownerAmount}
            inputMode="decimal"
            aria-invalid={errors.amount !== undefined}
            className={`${fieldClass} read-only:bg-surface read-only:text-muted-foreground`}
          />
          {!ownerAmount && (
            <span className="text-xs text-muted-foreground" data-testid="agreement-owner-amount">
              {agreement.quote ? t("managerQuoteOnly") : t("noQuoteOwner")}
            </span>
          )}
          {error("amount")}
        </label>
        {reason && (
          <label className="flex flex-col gap-1 text-sm">
            {agreement.quote ? t("reasonOther") : t("reasonNoQuote")}
            <input
              name="reason"
              value={fields.reason}
              onChange={(e) => set({ reason: e.target.value })}
              maxLength={REASON_MAX}
              placeholder={t("reasonPlaceholder")}
              aria-invalid={errors.amountReason !== undefined}
              className={fieldClass}
            />
            {error("amountReason")}
          </label>
        )}
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1">{t("team")}</legend>
          {fields.team.map((row, i) => (
            <div key={i} className="flex items-center gap-2" data-testid="agreement-member">
              <select
                aria-label={i === 0 ? t("lead") : t("helper")}
                value={row.userId}
                onChange={(e) => setRow(i, { userId: e.target.value })}
                className={`${fieldClass} min-w-0 flex-1`}
              >
                {people
                  .filter((p) => p.id === row.userId || !fields.team.some((r) => r.userId === p.id))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
              <input
                aria-label={t("share")}
                value={row.percent}
                onChange={(e) => setRow(i, { percent: e.target.value })}
                inputMode="decimal"
                className={`${fieldClass} w-20`}
              />
              <span aria-hidden>%</span>
              {i > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => set({ team: fields.team.filter((_, j) => j !== i) })}
                >
                  {t("remove")}
                </Button>
              )}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">{t("leadNote")}</p>
          {unused.length > 0 && fields.team.length < TEAM_MAX && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => set({ team: [...fields.team, { userId: unused[0]!.id, percent: "" }] })}
            >
              {t("addHelper")}
            </Button>
          )}
          {error("team")}
        </fieldset>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-sm">
            {t("date")}
            <input
              type="date"
              name="visitDate"
              value={fields.visitDate}
              min={today}
              onChange={(e) => set({ visitDate: e.target.value })}
              aria-invalid={errors.visitDate !== undefined}
              className={fieldClass}
            />
            {error("visitDate")}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t("time")}
            <input
              type="time"
              name="visitTime"
              value={fields.visitTime}
              onChange={(e) => set({ visitTime: e.target.value })}
              aria-invalid={errors.visitTime !== undefined}
              className={fieldClass}
            />
            {error("visitTime")}
          </label>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          {t("minutes")}
          <input
            name="minutes"
            value={fields.minutes}
            onChange={(e) => set({ minutes: e.target.value })}
            inputMode="numeric"
            placeholder={t("minutesPlaceholder")}
            aria-invalid={errors.plannedMinutes !== undefined}
            className={fieldClass}
          />
          {error("plannedMinutes")}
        </label>
        {failure && (
          <p className="text-sm text-destructive" role="alert">
            {failure}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="touch" className="flex-1" disabled={busy || blocked}>
            {t("save")}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}

interface AmountProps {
  orderNumber: string;
  agreedCents: number;
  onClose: () => void;
  onDone: () => void;
}

/** «Изменить сумму»: a new agreed amount until Finish, with a reason (B1b). */
export function AmountSheet({ orderNumber, agreedCents, onClose, onDone }: AmountProps) {
  const t = useTranslations("orders.agreement");
  const failureOf = useFailure();
  const [amount, setAmount] = useState(amountField(agreedCents));
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<AgreementErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setFailure(null);
    const cents = parseAmountInput(amount);
    const local: AgreementErrors = {};
    if (cents === null) local.amount = "invalid";
    if (reason.trim().length === 0) local.amountReason = "required";
    if (Object.keys(local).length > 0) {
      setErrors(local);
      return;
    }
    setErrors({});
    setBusy(true);
    let result: AgreementResult;
    try {
      result = await changeAmountAction(orderNumber, agreedCents, cents!, reason);
    } catch {
      result = { status: "error" };
    }
    setBusy(false);
    if (result.status === "ok") onDone();
    else if (result.status === "invalid") setErrors(result.errors);
    else setFailure(failureOf(result, orderNumber));
  };

  const error = (field: "amount" | "amountReason") =>
    errors[field] && (
      <span className="text-xs text-destructive">
        {t(`errors.${field}.${errors[field]}` as Parameters<typeof t>[0])}
      </span>
    );

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("amountTitle", { number: orderNumber })}
      description={t("amountDescription", { amount: formatMoney(agreedCents) })}
    >
      <form
        className="flex flex-col gap-4"
        data-testid="amount-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t("newAmount")}
          <input
            name="amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            aria-invalid={errors.amount !== undefined}
            className={fieldClass}
          />
          {error("amount")}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("reasonChange")}
          <input
            name="reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={REASON_MAX}
            placeholder={t("reasonPlaceholder")}
            aria-invalid={errors.amountReason !== undefined}
            className={fieldClass}
          />
          {error("amountReason")}
        </label>
        {failure && (
          <p className="text-sm text-destructive" role="alert">
            {failure}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="touch" className="flex-1" disabled={busy}>
            {t("amountSave")}
          </Button>
          <Button type="button" variant="outline" size="touch" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
