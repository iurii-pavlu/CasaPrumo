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
  /** Only the owner may override (docs/BACKEND.md §3, invariant 2). */
  canOverride: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Moving to "Сдано и оплачено" without a confirmed payment. */
export function PaidOverrideDialog({ orderNumber, canOverride, onCancel, onConfirm }: PaidProps) {
  const t = useTranslations("orders");
  return (
    <Dialog open={orderNumber !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("paidDialog.title", { number: orderNumber ?? "" })}</DialogTitle>
          <DialogDescription>
            {canOverride ? t("paidDialog.ownerBody") : t("paidDialog.managerBody")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {canOverride ? t("dialog.cancel") : t("dialog.ok")}
          </Button>
          {canOverride && <Button onClick={onConfirm}>{t("paidDialog.confirm")}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
