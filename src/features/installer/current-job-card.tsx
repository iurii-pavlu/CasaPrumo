"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Camera, Clock, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { InstallerJob } from "@/demo/types";
import { formatClock } from "@/lib/dates";
import { formatMoney, minutesBetween, splitMinutes } from "@/lib/format";
import { AccessBadge } from "./access-badge";
import {
  MIN_PHOTOS_AFTER,
  canFinish,
  missingChecklist,
  type JobProgress,
  type WorkdayAction,
} from "./job-flow";
import { PixQrPlaceholder } from "./pix-qr-placeholder";

interface Props {
  job: InstallerJob;
  progress: JobProgress;
  position: number;
  total: number;
  dispatch: React.Dispatch<WorkdayAction>;
  /** Prototype: show the Pix error state (`?pix=error`). */
  pixError?: boolean;
}

/** Current job: details, checklist and Iniciar → Finalizar → Pix → Pago (S-26, BACKEND.md 4.4). */
export function CurrentJobCard({ job, progress, position, total, dispatch, pixError = false }: Props) {
  const t = useTranslations("installer");
  const tCities = useTranslations("cities");
  const now = () => new Date().toISOString();
  const amount = formatMoney(job.amountCents);
  const locked = progress.status === "paid";
  const missing = missingChecklist(progress);
  const [pixRetried, setPixRetried] = useState(false);

  return (
    <article
      data-testid="current-job"
      data-status={progress.status}
      className="flex flex-col gap-2.5 rounded-[14px] border border-border bg-card p-3.5 text-[13.5px]"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
            {t("jobOf", { time: job.scheduledTime, n: position, total })}
          </div>
          <h2 className="mt-0.5 text-base font-bold">
            {job.clientFirstName} · {job.place}
          </h2>
          <span className="text-[12.5px] text-muted-foreground">
            {job.district}, {tCities(job.cityId)}
          </span>
        </div>
        <AccessBadge status={job.accessStatus} />
      </div>

      <div className="flex flex-col gap-1 rounded-[10px] bg-surface p-2.5">
        <span>
          <b className="font-semibold">{t("details.service")}</b> {job.details.service}
        </span>
        <span>
          <b className="font-semibold">{t("details.surface")}</b> {job.details.surface}
        </span>
        <span>
          <b className="font-semibold">{t("details.anchors")}</b> {job.details.anchors}
        </span>
      </div>

      {job.checklist.map((item) => (
        <label key={item} className="flex min-h-12 items-center gap-2.5">
          <input
            type="checkbox"
            className="size-5 accent-primary"
            checked={progress.checked.includes(item)}
            disabled={locked}
            onChange={() => dispatch({ type: "toggleCheck", item })}
          />
          {t(`checklist.${item}`)}
        </label>
      ))}

      {progress.status === "ready" && (
        <>
          <Button
            size="touch"
            className="min-h-[52px]"
            onClick={() => dispatch({ type: "start", at: now() })}
          >
            {t("start")}
          </Button>
          <span className="text-center text-xs text-muted-foreground">{t("startHint")}</span>
        </>
      )}

      {progress.status === "running" && (
        <>
          <div className="flex items-center gap-2 rounded-[10px] bg-accent-soft px-3 py-2.5 font-semibold text-[#1F3B5C]">
            <Clock className="size-[18px] text-primary" aria-hidden="true" />
            {t("running", { time: formatClock(progress.startedAt ?? now()) })}
          </div>
          <span className="text-xs text-muted-foreground">{t("photosBeforeHint")}</span>
          <div className="flex items-center justify-between gap-2">
            <span data-testid="photos-after">
              {t("photosAfter", { count: progress.photosAfter, min: MIN_PHOTOS_AFTER })}
            </span>
            <Button variant="outline" className="min-h-12" onClick={() => dispatch({ type: "addPhoto" })}>
              <Camera className="size-4" aria-hidden="true" />
              {t("addPhoto")}
            </Button>
          </div>
          <Button
            size="touch"
            variant="success"
            className="min-h-[52px]"
            disabled={!canFinish(progress)}
            onClick={() => dispatch({ type: "finish", at: now() })}
          >
            {t("finish")}
          </Button>
          {!canFinish(progress) && (
            <span className="text-center text-xs text-muted-foreground" data-testid="finish-needs">
              {progress.photosAfter < MIN_PHOTOS_AFTER
                ? t("finishNeedsPhotos", { min: MIN_PHOTOS_AFTER })
                : t("finishNeedsChecklist", { count: missing.length })}
            </span>
          )}
        </>
      )}

      {progress.status === "awaitingPayment" &&
        (pixError && !pixRetried ? (
          <PixError amount={amount} onRetry={() => setPixRetried(true)} />
        ) : (
          <>
            <div className="flex items-center gap-3 rounded-xl border border-border p-3">
              <PixQrPlaceholder label={t("pixQrLabel")} />
              <div className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">{t("pixTo")}</span>
                <b className="text-[22px] font-bold">{amount}</b>
                <span className="text-[12.5px] text-warning">{t("awaitingPayment")}</span>
              </div>
            </div>
            <Button
              variant="dashed"
              className="min-h-12"
              onClick={() => dispatch({ type: "paymentReceived", at: now() })}
            >
              {t("simulatePayment")}
            </Button>
          </>
        ))}

      {progress.status === "paid" && <PaidBlock job={job} progress={progress} dispatch={dispatch} />}
    </article>
  );
}

function PixError({ amount, onRetry }: { amount: string; onRetry: () => void }) {
  const t = useTranslations("installer");
  const [notified, setNotified] = useState(false);
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-xl border border-[#F3C7C3] bg-[#FDECEC] p-3"
      data-testid="pix-error"
    >
      <span className="flex items-center gap-2 font-semibold text-destructive">
        <TriangleAlert className="size-4" aria-hidden="true" />
        {t("pixError", { amount })}
      </span>
      <Button variant="outline" className="min-h-12" onClick={onRetry}>
        {t("pixRetry")}
      </Button>
      <Button
        variant="outline"
        className="min-h-12"
        disabled={notified}
        onClick={() => {
          setNotified(true);
          toast(t("pixOtherNotified"));
        }}
      >
        {t("pixOther")}
      </Button>
    </div>
  );
}

function PaidBlock({ job, progress, dispatch }: Pick<Props, "job" | "progress" | "dispatch">) {
  const t = useTranslations("installer");
  const minutes =
    progress.startedAt && progress.finishedAt
      ? minutesBetween(new Date(progress.startedAt), new Date(progress.finishedAt))
      : 0;
  return (
    <>
      <div className="flex flex-col gap-1 rounded-xl bg-success-soft p-3 text-success-ink">
        <b className="text-base font-bold">{t("paidTitle", { amount: formatMoney(job.amountCents) })}</b>
        <span className="text-[13px]">{t("paidDuration", splitMinutes(minutes))}</span>
      </div>
      {/* Phase B opens WhatsApp (wa.me) with the prepared PT-BR message; the prototype sends nothing. */}
      <Button variant="whatsapp" size="touch" onClick={() => toast(t("askReviewDemo"))}>
        {t("askReview")}
      </Button>
      <span className="text-center text-xs text-muted-foreground">{t("askReviewHint")}</span>
      <Button size="touch" onClick={() => dispatch({ type: "next" })}>
        {t("nextJob")}
      </Button>
    </>
  );
}
