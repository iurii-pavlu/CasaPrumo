"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { parseAmountInput } from "@/features/finance/logic";
import { sumCents } from "@/lib/money";
import {
  commissionMethods,
  commissionTotals,
  MAX_PER_PAYOUT,
  orderTotal,
  payoutOf,
  preselected,
  selectedTotal,
  type CommissionMethod,
  type PartnerCommission,
} from "./commissions";
import { commissionText } from "./logic";

/** Test ids of the rows by kind. */
const KIND_TESTID = { accrual: "commission", correction: "correction", top_up: "top-up" } as const;

const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";

export interface PayRequest {
  ids: string[];
  totalCents: number;
  method: CommissionMethod;
  paidOn: string;
}

interface Props {
  commissions: readonly PartnerCommission[];
  /** São Paulo today, the payout day offered. */
  today: string;
  busy: boolean;
  onPay: (request: PayRequest) => Promise<boolean>;
  onCancel: (commission: PartnerCommission, reason: string) => Promise<boolean>;
  /** Undoes the payout `payoutId` (every commission it paid). */
  onUndo: (payoutId: string, totalCents: number, reason: string) => Promise<boolean>;
  /** The owner's correction on the order of `accrual` (centavos, plus or minus). */
  onCorrect: (
    accrual: PartnerCommission,
    amountCents: number,
    reason: string,
    expectedOrderTotalCents: number,
  ) => Promise<boolean>;
}

/**
 * «Комиссии» on the partner card (B-42b, owner only): what is accrued (to
 * pick and pay), what was paid and when, what was cancelled. One payout pays
 * the chosen commissions with one expense in Finance; the server checks the
 * total shown here. A payout made by mistake (or whose Pix came back) is
 * undone as a whole, with a reason; the dialog names every order it paid.
 */
export function CommissionCard({ commissions, today, busy, onPay, onCancel, onUndo, onCorrect }: Props) {
  const t = useTranslations("partners.card.commissions");
  const tMethods = useTranslations("partners.card.commissions.methods");
  const locale = useLocale();
  const accrued = commissions.filter((c) => c.status === "accrued");
  const [picked, setPicked] = useState<Set<string>>(() => preselected(commissions));
  const [paying, setPaying] = useState(false);
  const [method, setMethod] = useState<CommissionMethod>("pix");
  const [paidOn, setPaidOn] = useState(today);
  const [cancelling, setCancelling] = useState<PartnerCommission | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState<PartnerCommission | null>(null);
  const [direction, setDirection] = useState<"plus" | "minus">("plus");
  const [amountText, setAmountText] = useState("");
  const typed = parseAmountInput(amountText);
  const delta = typed === null ? null : direction === "plus" ? typed : -typed;
  const currentTotal = correcting ? orderTotal(commissions, correcting.orderNumber) : 0;
  const newTotal = delta === null ? null : currentTotal + delta;
  const closeCorrection = () => {
    setCorrecting(null);
    setDirection("plus");
    setAmountText("");
    setReason("");
  };
  const signed = (cents: number) => `${cents < 0 ? "−" : "+"}${formatMoney(Math.abs(cents))}`;
  const [reason, setReason] = useState("");
  const undoList = undoing ? payoutOf(commissions, undoing) : [];
  const undoTotal = sumCents(undoList.map((c) => c.amountCents));
  const closeReason = (close: () => void) => {
    close();
    setReason("");
  };
  const totals = commissionTotals(commissions);
  // Only accrued ones still on the list count: a refresh may have paid or cancelled one.
  const chosen = new Set([...picked].filter((id) => accrued.some((c) => c.id === id)));
  const total = selectedTotal(commissions, chosen);
  const overLimit = chosen.size > MAX_PER_PAYOUT;

  const toggle = (id: string) =>
    setPicked((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Card className="gap-3 p-4" data-testid="partner-commissions">
      <CardLabel>{t("title")}</CardLabel>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div className="flex flex-col">
          <dt className="text-muted-foreground">{t("due")}</dt>
          <dd className="font-semibold tabular-nums" data-testid="commissions-due">
            {formatMoney(totals.accruedCents)}
          </dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-muted-foreground">{t("paid")}</dt>
          <dd className="font-semibold tabular-nums">{formatMoney(totals.paidCents)}</dd>
        </div>
      </dl>

      {commissions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm" aria-label={t("title")}>
          {commissions.map((c) => (
            <li
              key={c.id}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 last:border-b-0 last:pb-0"
              data-testid={`${KIND_TESTID[c.kind]}-${c.orderNumber.slice(1)}`}
              data-status={c.status}
            >
              <label className="flex min-h-11 items-center gap-2.5">
                {c.status === "accrued" && (
                  <input
                    type="checkbox"
                    checked={chosen.has(c.id)}
                    onChange={() => toggle(c.id)}
                    className="size-4 accent-primary"
                    aria-label={t("pick", { number: c.orderNumber })}
                  />
                )}
                <span className="flex flex-col">
                  <b className="font-semibold">
                    {c.orderNumber} ·{" "}
                    {c.kind === "correction" ? signed(c.amountCents) : formatMoney(c.amountCents)}
                  </b>
                  <span className="text-xs text-muted-foreground">
                    {c.kind === "correction"
                      ? t("correctionOf", { reason: c.reason ?? "" })
                      : t(c.kind === "top_up" ? "topUpOf" : "rateOf", {
                          rate: commissionText(c.rateBp, locale),
                          base: formatMoney(c.baseCents),
                        })}
                  </span>
                </span>
              </label>
              {c.kind === "accrual" && c.status !== "cancelled" && (
                <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => setCorrecting(c)}>
                  {t("correct")}
                </Button>
              )}
              {c.status === "accrued" ? (
                <Button variant="ghost" className="min-h-11" onClick={() => setCancelling(c)}>
                  {t("cancel")}
                </Button>
              ) : c.status === "paid" ? (
                <span className="flex flex-wrap items-center justify-end gap-x-2">
                  <span className="text-xs text-ink-soft">
                    {t("paidOn", {
                      date: c.paidOn ? formatDate(c.paidOn) : "—",
                      method: c.method ? tMethods(c.method) : "—",
                    })}
                  </span>
                  {c.payoutId && (
                    <Button
                      variant="ghost"
                      className="min-h-11"
                      disabled={busy}
                      onClick={() => setUndoing(c.payoutId)}
                    >
                      {t("undo")}
                    </Button>
                  )}
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">{t("cancelled")}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {accrued.length > 0 && (
        <Button
          className="min-h-11 font-semibold md:self-start"
          disabled={chosen.size === 0 || total <= 0 || overLimit || busy}
          onClick={() => {
            setPaidOn(today);
            setPaying(true);
          }}
        >
          {t("pay", { total: formatMoney(total) })}
        </Button>
      )}
      {overLimit && (
        <p className="text-xs text-destructive" role="alert">
          {t("limit", { max: MAX_PER_PAYOUT })}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{t("note")}</p>

      <Dialog open={paying} onOpenChange={(open) => !open && setPaying(false)}>
        <DialogContent data-testid="pay-commissions">
          <DialogHeader>
            <DialogTitle>{t("payTitle", { total: formatMoney(total) })}</DialogTitle>
            <DialogDescription>{t("payBody", { count: chosen.size })}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 text-[13px]">
            <label className="flex flex-col gap-1">
              <span className="text-ink-soft">{t("method")}</span>
              <select
                value={method}
                onChange={(e) => setMethod(e.target.value as CommissionMethod)}
                className={field}
              >
                {commissionMethods.map((m) => (
                  <option key={m} value={m}>
                    {tMethods(m)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-ink-soft">{t("paidOnLabel")}</span>
              <input
                type="date"
                value={paidOn}
                max={today}
                min="2020-01-01"
                onChange={(e) => setPaidOn(e.target.value)}
                className={field}
              />
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" className="min-h-11" onClick={() => setPaying(false)}>
              {t("back")}
            </Button>
            <Button
              className="min-h-11 font-semibold"
              disabled={busy || !paidOn || paidOn > today}
              onClick={async () => {
                const ok = await onPay({ ids: [...chosen], totalCents: total, method, paidOn });
                if (ok) setPaying(false);
              }}
            >
              {t("payConfirm", { total: formatMoney(total) })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={cancelling !== null}
        onOpenChange={(open) => !open && closeReason(() => setCancelling(null))}
      >
        <DialogContent data-testid="cancel-commission">
          <DialogHeader>
            <DialogTitle>
              {t("cancelTitle", {
                number: cancelling?.orderNumber ?? "",
                amount: formatMoney(cancelling?.amountCents ?? 0),
              })}
            </DialogTitle>
            <DialogDescription>{t("cancelBody")}</DialogDescription>
          </DialogHeader>
          <label className="flex flex-col gap-1 text-[13px]">
            <span className="text-ink-soft">{t("reason")}</span>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={300}
              className="w-full rounded-md border border-input bg-card px-2 py-1.5"
            />
          </label>
          <DialogFooter>
            <Button
              variant="outline"
              className="min-h-11"
              onClick={() => closeReason(() => setCancelling(null))}
            >
              {t("back")}
            </Button>
            <Button
              variant="destructive"
              className="min-h-11"
              disabled={busy || reason.trim().length < 5}
              onClick={async () => {
                if (!cancelling) return;
                const ok = await onCancel(cancelling, reason);
                if (ok) closeReason(() => setCancelling(null));
              }}
            >
              {t("cancelConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={undoing !== null} onOpenChange={(open) => !open && closeReason(() => setUndoing(null))}>
        <DialogContent data-testid="undo-payout">
          <DialogHeader>
            <DialogTitle>{t("undoTitle", { total: formatMoney(undoTotal) })}</DialogTitle>
            <DialogDescription>
              {t("undoBody", {
                count: undoList.length,
                orders: undoList.map((c) => c.orderNumber).join(", "),
              })}
            </DialogDescription>
          </DialogHeader>
          <label className="flex flex-col gap-1 text-[13px]">
            <span className="text-ink-soft">{t("reason")}</span>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={300}
              className="w-full rounded-md border border-input bg-card px-2 py-1.5"
            />
          </label>
          <DialogFooter>
            <Button
              variant="outline"
              className="min-h-11"
              onClick={() => closeReason(() => setUndoing(null))}
            >
              {t("back")}
            </Button>
            <Button
              variant="destructive"
              className="min-h-11"
              disabled={busy || reason.trim().length < 5 || undoList.length === 0}
              onClick={async () => {
                if (!undoing) return;
                const ok = await onUndo(undoing, undoTotal, reason);
                if (ok) closeReason(() => setUndoing(null));
              }}
            >
              {t("undoConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={correcting !== null} onOpenChange={(open) => !open && closeCorrection()}>
        <DialogContent data-testid="correct-commission">
          <DialogHeader>
            <DialogTitle>{t("correctTitle", { number: correcting?.orderNumber ?? "" })}</DialogTitle>
            <DialogDescription>{t("correctBody", { total: formatMoney(currentTotal) })}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 text-[13px]">
            <label className="flex flex-col gap-1">
              <span className="text-ink-soft">{t("direction")}</span>
              <select
                value={direction}
                onChange={(e) => setDirection(e.target.value as "plus" | "minus")}
                className={field}
              >
                <option value="plus">{t("plus")}</option>
                <option value="minus">{t("minus")}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-ink-soft">{t("amount")}</span>
              <input
                inputMode="decimal"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                placeholder="0,00"
                className={field}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-ink-soft">{t("reason")}</span>
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                maxLength={300}
                className="w-full rounded-md border border-input bg-card px-2 py-1.5"
              />
            </label>
            {newTotal !== null &&
              (newTotal < 0 ? (
                <p className="text-xs text-destructive" role="alert">
                  {t("belowZero")}
                </p>
              ) : (
                <p className="text-xs text-ink-soft">{t("newTotal", { total: formatMoney(newTotal) })}</p>
              ))}
          </div>
          <DialogFooter>
            <Button variant="outline" className="min-h-11" onClick={closeCorrection}>
              {t("back")}
            </Button>
            <Button
              className="min-h-11 font-semibold"
              disabled={
                busy || delta === null || newTotal === null || newTotal < 0 || reason.trim().length < 5
              }
              onClick={async () => {
                if (!correcting || delta === null) return;
                if (await onCorrect(correcting, delta, reason, currentTotal)) closeCorrection();
              }}
            >
              {t("correctConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
