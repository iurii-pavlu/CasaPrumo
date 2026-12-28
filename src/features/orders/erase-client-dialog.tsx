"use client";

import { useCallback, useEffect, useState } from "react";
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
import { eraseClientAction, previewErasureAction, type ErasureRefusal } from "./client-erasure-actions";
import { formatDate, localDateOf } from "@/lib/dates";
import { nameConfirmed, type ErasurePreview } from "./erasure";

interface Props {
  clientId: string;
  /** The name the panel shows, until the server's answer is here. */
  name: string;
  onClose: () => void;
  /** The client is erased. `filesLeft`: the files go within the hour. */
  onErased: (filesLeft: boolean) => void;
}

/**
 * «Удалить по запросу» with the database (LGPD, C-30; docs/LGPD.md): what goes,
 * what goes into the closed archive and until when (C-30c), what stays, what the owner does by hand, then the client's name typed as the
 * confirmation. Open orders and cases stop it; money that does not match is
 * confirmed on its own.
 */
export function EraseClientDialog({ clientId, name, onClose, onErased }: Props) {
  const t = useTranslations("orders.lgpd");
  const [preview, setPreview] = useState<ErasurePreview | null>(null);
  const [failure, setFailure] = useState<ErasureRefusal | null>(null);
  const [requested, setRequested] = useState(false);
  const [settled, setSettled] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await previewErasureAction(clientId);
      if (result.status === "ok") setPreview(result.preview);
      else setFailure(result.status);
    } catch {
      setFailure("error");
    }
  }, [clientId]);
  useEffect(() => {
    // The state is set only when the server's answer is here.
    void Promise.resolve().then(load);
  }, [load]);

  const erase = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const result = await eraseClientAction({ clientId, typedName: typed, moneySettled: settled });
      if (result.status === "ok") {
        onErased(result.filesLeft);
        return;
      }
      setFailure(result.status);
      // An order or a payment changed meanwhile: show how it stands now.
      if (["open_orders", "open_cases", "money"].includes(result.status)) await load();
    } catch {
      setFailure("error");
    }
    setBusy(false);
  };

  const blocked = !!preview && (preview.openOrders.length > 0 || preview.openCases.length > 0);
  const money = !!preview && preview.moneyOrders.length > 0;
  const ready =
    !!preview && !blocked && requested && (!money || settled) && nameConfirmed(preview.name, typed) && !busy;
  const shown = preview?.name ?? name;
  const until = preview?.archiveUntil ? formatDate(localDateOf(preview.archiveUntil)) : null;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto" data-testid="erase-client">
        <DialogHeader>
          <DialogTitle>{t("eraseTitle", { name: shown })}</DialogTitle>
          <DialogDescription>{t("server.forever")}</DialogDescription>
        </DialogHeader>
        {!preview && !failure && (
          <p className="text-sm text-muted-foreground" role="status">
            {t("server.loading")}
          </p>
        )}
        {preview && blocked && (
          <div
            className="flex flex-col gap-1 rounded-md bg-warning-soft p-3 text-[13px]"
            role="alert"
            data-testid="erase-blocked"
          >
            {preview.openOrders.length > 0 && (
              <p>{t("server.openOrders", { orders: preview.openOrders.join(", ") })}</p>
            )}
            {preview.openCases.length > 0 && (
              <p>{t("server.openCases", { orders: preview.openCases.join(", ") })}</p>
            )}
          </div>
        )}
        {preview && !blocked && (
          <div className="flex flex-col gap-3 text-[13px]">
            <dl className="flex flex-col gap-2">
              <div>
                <dt className="font-semibold">{t("server.goesTitle")}</dt>
                <dd>{t("server.goes", preview.counts)}</dd>
              </div>
              {until && (
                <div data-testid="erase-archive">
                  <dt className="font-semibold">{t("server.archiveTitle", { date: until })}</dt>
                  <dd>{t("server.archive", preview.counts)}</dd>
                </div>
              )}
              <div>
                <dt className="font-semibold">{t("server.staysTitle")}</dt>
                <dd>
                  {preview.orders.length > 0
                    ? t("server.stays", { orders: preview.orders.join(", ") })
                    : t("server.staysNoOrders")}
                </dd>
              </div>
              <div>
                <dt className="font-semibold">{t("server.byHandTitle")}</dt>
                <dd>{t("server.byHand")}</dd>
                <dd>{until ? t("server.tellArchive", { date: until }) : t("server.tell")}</dd>
              </div>
            </dl>
            <p className="rounded-md bg-warning-soft px-3 py-2">{t("server.dispute")}</p>
            {money && (
              <label className="flex min-h-11 items-start gap-2.5 rounded-md bg-warning-soft px-3 py-2">
                <input
                  type="checkbox"
                  checked={settled}
                  onChange={(e) => setSettled(e.target.checked)}
                  className="mt-0.5 size-4 shrink-0 accent-primary"
                />
                {t("server.money", { orders: preview.moneyOrders.join(", ") })}
              </label>
            )}
            <label className="flex min-h-11 items-center gap-2.5">
              <input
                type="checkbox"
                checked={requested}
                onChange={(e) => setRequested(e.target.checked)}
                className="size-4 shrink-0 accent-primary"
              />
              {t("eraseRequested", { name: shown })}
            </label>
            <label className="flex flex-col gap-1">
              {t("server.typeName", { name: shown })}
              <input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={200}
                className="min-h-11 rounded-md border border-input bg-card px-3 text-base"
              />
            </label>
          </div>
        )}
        {failure && (
          <p className="text-sm text-destructive" role="alert" data-testid="erase-failure">
            {t(`server.failed.${failure}`)}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
          {!blocked && (
            <Button variant="destructive" disabled={!ready} onClick={() => void erase()}>
              {busy ? t("server.busy") : t("eraseConfirm")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
