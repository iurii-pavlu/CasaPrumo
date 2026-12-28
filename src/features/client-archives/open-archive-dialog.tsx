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
import { openArchiveAction, type ArchiveRefusal } from "./actions";
import { ARCHIVE_REASONS, type ArchiveListItem, type ArchiveReason, type OpenedArchive } from "./archive";

interface Props {
  item: ArchiveListItem;
  onClose: () => void;
  onOpened: (archive: OpenedArchive) => void;
}

/** Why the archive is opened: one of the reasons it is kept for. Each opening is in the journal. */
export function OpenArchiveDialog({ item, onClose, onOpened }: Props) {
  const t = useTranslations("clientArchives");
  const [reason, setReason] = useState<ArchiveReason | null>(null);
  const [failure, setFailure] = useState<ArchiveRefusal | null>(null);
  const [busy, setBusy] = useState(false);

  const open = async () => {
    if (!reason) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await openArchiveAction({ clientId: item.clientId, reason });
      if (result.status === "ok") {
        onOpened(result.archive);
        return;
      }
      setFailure(result.status);
    } catch {
      setFailure("error");
    }
    setBusy(false);
  };

  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto" data-testid="open-archive">
        <DialogHeader>
          <DialogTitle>
            {t("ask.title", { orders: item.orders.map((o) => o.label).join(", ") || "—" })}
          </DialogTitle>
          <DialogDescription>{t("ask.body")}</DialogDescription>
        </DialogHeader>
        <fieldset className="flex flex-col gap-1 text-[13px]">
          <legend className="font-semibold">{t("ask.reason")}</legend>
          {ARCHIVE_REASONS.map((r) => (
            <label key={r} className="flex min-h-11 items-center gap-2.5">
              <input
                type="radio"
                name="archive-reason"
                checked={reason === r}
                onChange={() => setReason(r)}
                className="size-4 shrink-0 accent-primary"
              />
              {t(`reasons.${r}`)}
            </label>
          ))}
        </fieldset>
        {failure && (
          <p className="text-sm text-destructive" role="alert">
            {t(`failed.${failure}`)}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" className="min-h-11" onClick={onClose} disabled={busy}>
            {t("ask.cancel")}
          </Button>
          <Button className="min-h-11" disabled={!reason || busy} onClick={() => void open()}>
            {busy ? t("ask.busy") : t("open")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
