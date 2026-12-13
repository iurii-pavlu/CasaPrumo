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

interface Props {
  /** Client name the dialog is about; null = closed. */
  name: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/** "Экспорт данных клиента" (LGPD art. 18): confirm, then a JSON file is downloaded. */
export function ExportDataDialog({ name, onCancel, onConfirm }: Props) {
  const t = useTranslations("orders.lgpd");
  return (
    <Dialog open={name !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("exportTitle", { name: name ?? "" })}</DialogTitle>
          <DialogDescription>{t("exportBody")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {t("cancel")}
          </Button>
          <Button onClick={onConfirm}>{t("exportConfirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Удалить по запросу" (owner, docs/BACKEND.md §1: hard delete only through
 * the logged LGPD procedure). Phase A shows the confirmation only.
 */
export function EraseDataDialog({ name, onCancel, onConfirm }: Props) {
  const t = useTranslations("orders.lgpd");
  const [requested, setRequested] = useState(false);
  const close = () => {
    setRequested(false);
    onCancel();
  };
  return (
    <Dialog open={name !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("eraseTitle", { name: name ?? "" })}</DialogTitle>
          <DialogDescription>{t("eraseBody")}</DialogDescription>
        </DialogHeader>
        <label className="flex min-h-11 items-center gap-2.5 text-[13px]">
          <input
            type="checkbox"
            checked={requested}
            onChange={(e) => setRequested(e.target.checked)}
            className="size-4 accent-primary"
          />
          {t("eraseRequested", { name: name ?? "" })}
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {t("cancel")}
          </Button>
          <Button
            variant="destructive"
            disabled={!requested}
            onClick={() => {
              setRequested(false);
              onConfirm();
            }}
          >
            {t("eraseConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
