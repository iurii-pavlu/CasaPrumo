"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Copy, FlaskConical, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { qrPath } from "@/features/auth/qr";
import { formatClock } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import type { PixView } from "./job-flow";

/**
 * "Pix test mode" (B-23): shown wherever the phone shows Pix while the bank
 * mock runs (no Banco Inter account yet). Its QR codes cannot be paid.
 */
export function PixTestModeBadge({ className = "" }: { className?: string }) {
  const t = useTranslations("installer.pix");
  return (
    <span
      data-testid="pix-test-mode"
      className={`inline-flex items-center gap-1 rounded-md bg-warning-soft px-2 py-1 text-[11px] font-bold tracking-[0.04em] text-warning uppercase ${className}`}
    >
      <FlaskConical className="size-3.5" aria-hidden="true" />
      {t("testMode")}
    </span>
  );
}

function QrCode({ payload, label }: { payload: string; label: string }) {
  const { size, path } = useMemo(() => qrPath(payload), [payload]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      width="176"
      height="176"
      shapeRendering="crispEdges"
      className="shrink-0 rounded-md"
      data-testid="pix-qr"
    >
      <rect width={size} height={size} fill="#FFFFFF" />
      <path d={path} fill="#1C252D" />
    </svg>
  );
}

interface Props {
  /** The order's charge as the server reported it; undefined while other visits of the order are open. */
  pix: PixView | undefined;
  /** Still due on the order (what the charge asks), for the states without a charge. */
  amountCents: number;
  /** The app runs Pix on the bank mock. */
  testMode: boolean;
  pending: boolean;
  /** Sends Finish again: the server shows the same QR or makes a new one. */
  onRenew: () => void;
}

/** The Pix block of a finished job on the phone (S-26, BACKEND §4.4, B-23). */
export function PixChargePanel({ pix, amountCents, testMode, pending, onRenew }: Props) {
  const t = useTranslations("installer");
  const tp = useTranslations("installer.pix");
  const shownCents = pix && "amountCents" in pix ? pix.amountCents : amountCents;
  const mock = testMode || Boolean(pix && "testMode" in pix && pix.testMode);

  const renew = (label: string) => (
    <Button
      variant="outline"
      className="min-h-12"
      disabled={pending}
      onClick={onRenew}
      data-testid="pix-renew"
    >
      <RefreshCw className="size-4" aria-hidden="true" />
      {label}
    </Button>
  );

  return (
    <div
      className={`flex flex-col gap-2 rounded-xl border p-3 ${mock ? "border-dashed border-warning" : "border-border"}`}
      data-testid="awaiting-pix"
      data-pix-state={pix?.state ?? "pending_visits"}
    >
      {mock && (
        <div className="flex flex-col gap-1">
          <PixTestModeBadge className="self-start" />
          <span className="text-xs text-warning">{tp("testModeHint")}</span>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t("pixTo")}</span>
        <b className="text-[22px] font-bold" data-testid="pix-amount">
          {formatMoney(shownCents)}
        </b>
      </div>

      {pix?.state === "active" && (
        <>
          <div className="flex justify-center">
            <QrCode payload={pix.qrPayload} label={tp("qrLabel")} />
          </div>
          <span className="text-[12.5px] text-warning">{t("awaitingPayment")}</span>
          <span className="text-xs text-muted-foreground" data-testid="pix-expires">
            {tp("validUntil", { time: formatClock(pix.expiresAt) })}
          </span>
          <Button
            variant="outline"
            className="min-h-12"
            onClick={() => {
              navigator.clipboard
                ?.writeText(pix.qrPayload)
                .then(() => toast(tp("copied")))
                .catch(() => toast.error(tp("copyFailed")));
            }}
          >
            <Copy className="size-4" aria-hidden="true" />
            {tp("copy")}
          </Button>
        </>
      )}

      {pix?.state === "expired" && (
        <>
          <span className="text-[12.5px] text-warning">{tp("expired")}</span>
          {renew(tp("newQr"))}
        </>
      )}

      {pix?.state === "confirming" && (
        <span className="text-[12.5px] text-success-ink">{tp("confirming")}</span>
      )}

      {pix?.state === "missing" && (
        <>
          <span className="text-[12.5px] text-warning">{tp("missing")}</span>
          {renew(tp("createQr"))}
        </>
      )}

      {pix?.state === "error" && (
        <div role="alert" className="flex flex-col gap-2">
          <span className="flex items-center gap-2 text-[12.5px] font-semibold text-destructive">
            <TriangleAlert className="size-4" aria-hidden="true" />
            {tp(`errors.${pix.code}`)}
          </span>
          {renew(tp("createQr"))}
        </div>
      )}

      {pix === undefined && (
        <span className="text-[12.5px] text-muted-foreground">{tp("afterAllVisits")}</span>
      )}
    </div>
  );
}
