"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { refusalReasons, type RefusalReason } from "@/demo/orders-board";
import { OVERRIDE_REASON_MAX, overrideReasonError } from "./move-form";

interface RefusalProps {
  /** Order number being moved to "lost"; null = closed. */
  orderNumber: string | null;
  onCancel: () => void;
  onConfirm: (reason: RefusalReason) => void;
}

/** Moving to "Потерян" asks why (docs/PLANNER_DEV.md Appendix A). */
export function RefusalDialog({ orderNumber, onCancel, onConfirm }: RefusalProps) {
  const t = useTranslations("orders");
  const [reason, setReason] = useState<RefusalReason | null>(null);
  const close = () => {
    setReason(null);
    onCancel();
  };
  return (
    <Dialog open={orderNumber !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("refusalDialog.title", { number: orderNumber ?? "" })}</DialogTitle>
          <DialogDescription>{t("refusalDialog.body")}</DialogDescription>
        </DialogHeader>
        <fieldset className="flex flex-col gap-1">
          <legend className="sr-only">{t("refusalDialog.legend")}</legend>
          {refusalReasons.map((r) => (
            <label key={r} className="flex min-h-11 items-center gap-2.5 rounded-md px-2 hover:bg-surface">
              <input
                type="radio"
                name="refusal"
                value={r}
                checked={reason === r}
                onChange={() => setReason(r)}
                className="size-4 accent-primary"
              />
              {t(`refusal.${r}`)}
            </label>
          ))}
        </fieldset>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {t("dialog.cancel")}
          </Button>
          <Button
            disabled={reason === null}
            onClick={() => {
              if (!reason) return;
              setReason(null);
              onConfirm(reason);
            }}
          >
            {t("refusalDialog.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface PaidProps {
  orderNumber: string | null;
  /** Only the owner may mark an order paid on the board (docs/BACKEND.md §3, invariant 2). */
  canOverride: boolean;
  /** Confirmed payments already cover the order's amount: no override, no reason. */
  covered: boolean;
  /** True while the server saves the move. */
  busy?: boolean;
  onCancel: () => void;
  /** The owner's reason for a manual mark, or null when the payments cover it. */
  onConfirm: (reason: string | null) => void;
}

/**
 * Moving to "Сдано и оплачено". Covered by confirmed payments: a plain
 * confirmation. Otherwise the owner's override of invariant 2, with a reason
 * (3–300 characters) that goes to the journal (B-14).
 */
export function PaidOverrideDialog({
  orderNumber,
  canOverride,
  covered,
  busy,
  onCancel,
  onConfirm,
}: PaidProps) {
  const t = useTranslations("orders");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<"short" | "long" | null>(null);
  const close = () => {
    setReason("");
    setError(null);
    onCancel();
  };
  const confirm = () => {
    if (covered) {
      onConfirm(null);
      return;
    }
    const problem = overrideReasonError(reason);
    if (problem) {
      setError(problem);
      return;
    }
    onConfirm(reason.trim());
    setReason("");
    setError(null);
  };
  return (
    <Dialog open={orderNumber !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {covered
              ? t("paidDialog.coveredTitle", { number: orderNumber ?? "" })
              : t("paidDialog.title", { number: orderNumber ?? "" })}
          </DialogTitle>
          <DialogDescription>
            {!canOverride
              ? t("paidDialog.managerBody")
              : covered
                ? t("paidDialog.coveredBody")
                : t("paidDialog.ownerBody")}
          </DialogDescription>
        </DialogHeader>
        {canOverride && !covered && (
          <label className="flex flex-col gap-1 text-sm">
            {t("paidDialog.reason")}
            <textarea
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setError(null);
              }}
              placeholder={t("paidDialog.reasonPlaceholder")}
              maxLength={OVERRIDE_REASON_MAX}
              rows={2}
              aria-invalid={error !== null}
              data-testid="paid-override-reason"
              className="rounded-md border border-input bg-card p-2 text-base"
            />
            {error && (
              <span className="text-xs text-destructive" role="alert">
                {t(`paidDialog.errors.${error}`)}
              </span>
            )}
          </label>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {canOverride ? t("dialog.cancel") : t("dialog.ok")}
          </Button>
          {canOverride && (
            <Button onClick={confirm} disabled={busy}>
              {t("paidDialog.confirm")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
