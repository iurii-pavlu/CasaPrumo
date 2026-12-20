"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import type { LedgerEntry } from "@/demo/finance";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { useFinanceData } from "./finance-context";
import { receiptPath, uploadReceipt } from "./receipt-upload";

interface Props {
  /** An expense or an investment; income rows have no receipt. */
  entry: LedgerEntry;
  onOpenChange: (open: boolean) => void;
  /** `onServer` is false in the demo, where the receipt stays on this page. */
  onDone: (entry: LedgerEntry, onServer: boolean) => void;
}

/**
 * The receipt of one ledger row (B-27b): opens the stored one and attaches or
 * replaces it with a photo or a PDF. With the database the file goes to the
 * server, which keeps the old one and journals the change; in the demo the row
 * is only marked on this page.
 */
export function ReceiptDrawer({ entry, onOpenChange, onDone }: Props) {
  const t = useTranslations("finance");
  const locale = useLocale();
  const { onServer } = useFinanceData();
  const [file, setFile] = useState<File | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!file) {
      setFailure(t("receipt.status.noFile"));
      return;
    }
    setFailure(null);
    if (!onServer) {
      onDone({ ...entry, receipt: true }, false);
      onOpenChange(false);
      return;
    }
    setBusy(true);
    const { status } = await uploadReceipt(entry.id, entry.version ?? "", file);
    setBusy(false);
    if (status === "ok") {
      onDone({ ...entry, receipt: true }, true);
      onOpenChange(false);
    } else setFailure(t(`receipt.status.${status}`));
  };

  return (
    <Drawer
      open
      onOpenChange={onOpenChange}
      title={t(entry.receipt ? "receipt.titleReplace" : "receipt.title")}
      description={t("receipt.description", {
        name: entry.description[locale],
        amount: formatMoney(entry.amountCents),
        date: formatDate(entry.date),
      })}
    >
      <form
        className="flex flex-col gap-4"
        data-testid="receipt-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {entry.receipt &&
          (onServer ? (
            <a
              href={receiptPath(entry.id)}
              target="_blank"
              rel="noopener"
              className="text-sm text-primary underline underline-offset-4"
            >
              {t("receipt.open")}
            </a>
          ) : (
            <p className="text-sm text-muted-foreground">{t("receipt.attachedDemo")}</p>
          ))}
        <label className="flex flex-col gap-1 text-sm">
          {t(entry.receipt ? "receipt.fileReplace" : "receipt.file")}
          <input
            type="file"
            accept="image/*,application/pdf"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setFailure(null);
            }}
            className="text-sm"
            data-testid="receipt-file"
          />
          <span className="text-xs text-muted-foreground">
            {file ? t("add.receiptChosen", { name: file.name }) : t("add.receiptHint")}
          </span>
        </label>
        {failure && (
          <p className="text-sm text-destructive" role="alert">
            {failure}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="touch" className="flex-1" disabled={busy}>
            {t(entry.receipt ? "receipt.replace" : "receipt.attach")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="touch"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {t("add.cancel")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
