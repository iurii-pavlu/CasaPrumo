"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Camera, Clock, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { InstallerJob } from "@/demo/types";
import { formatClock } from "@/lib/dates";
import { formatMoney, minutesBetween, splitMinutes } from "@/lib/format";
import { askReviewFromPhoneAction } from "@/features/reviews/actions";
import { AccessBadge } from "./access-badge";
import {
  canFinish,
  missingChecklist,
  type JobProgress,
  type PhotoKind,
  type WorkdayAction,
} from "./job-flow";
import { MeasureSheet } from "./measure-sheet";
import { JobPhotos } from "./job-photos";
import { PhotoConsentQuestion } from "./photo-consent-question";
import { PixChargePanel } from "./pix-charge";
import { PixQrPlaceholder } from "./pix-qr-placeholder";
import type { PhotoUpload } from "./workday-context";

interface Props {
  job: InstallerJob;
  progress: JobProgress;
  position: number;
  total: number;
  dispatch: (action: WorkdayAction) => void;
  /** A step is on its way to the server: the buttons wait. */
  pending?: boolean;
  /** Setting "min photos after" (`jobs.rules`). */
  minPhotosAfter: number;
  /** Demo: every step on the device. Database: the server stores each step (B-21a). */
  source?: "demo" | "db";
  /** Prototype: show the Pix error state (`?pix=error`). */
  pixError?: boolean;
  /** Pix runs on the bank mock: "Pix test mode" (B-23). */
  pixTestMode?: boolean;
  /** Database: photos on their way to the server (B-21b). */
  uploading?: PhotoUpload | null;
  /** Database: uploads the chosen pictures (B-21b). */
  onPhotos?: (kind: PhotoKind, files: File[]) => void;
}

/** Current job: details, checklist and Iniciar → Finalizar → Pix → Pago (S-26, BACKEND.md 4.4). */
export function CurrentJobCard({
  job,
  progress,
  position,
  total,
  dispatch,
  pending = false,
  minPhotosAfter,
  source = "demo",
  pixError = false,
  pixTestMode = false,
  uploading = null,
  onPhotos = () => {},
}: Props) {
  const t = useTranslations("installer");
  const tCities = useTranslations("cities");
  const now = () => new Date().toISOString();
  const amount = formatMoney(job.amountCents);
  const demo = source === "demo";
  // Demo: the paid job is locked. Database: the checklist is stored with Finish, so it locks then.
  const locked = demo ? progress.status === "paid" : pending || Boolean(progress.finishedAt);
  const ready = canFinish(progress, minPhotosAfter);
  const busy = pending || uploading !== null;
  const photos = progress.photos ?? [];
  const beforePhotos = !demo && (
    <JobPhotos
      jobId={job.id}
      kind="before"
      photos={photos}
      label={t("photosBefore", { count: progress.photosBefore ?? 0 })}
      disabled={pending}
      uploading={uploading}
      onFiles={onPhotos}
    />
  );
  // C-08: measured between «У клиента» (Start) and Finish; before and after, only shown.
  const measure = <MeasureSheet job={job} canMeasure={progress.status === "running"} />;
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
          {measure}
          {!demo && <span className="text-xs text-muted-foreground">{t("photosBeforeHint")}</span>}
          {beforePhotos}
          <Button
            size="touch"
            className="min-h-[52px]"
            disabled={busy}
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
          {measure}
          {demo ? (
            <>
              <span className="text-xs text-muted-foreground">{t("photosBeforeHint")}</span>
              <div className="flex items-center justify-between gap-2">
                <span data-testid="photos-after">
                  {t("photosAfter", { count: progress.photosAfter, min: minPhotosAfter })}
                </span>
                <Button
                  variant="outline"
                  className="min-h-12"
                  disabled={pending}
                  onClick={() => dispatch({ type: "addPhoto" })}
                >
                  <Camera className="size-4" aria-hidden="true" />
                  {t("addPhoto")}
                </Button>
              </div>
            </>
          ) : (
            <>
              {beforePhotos}
              <JobPhotos
                jobId={job.id}
                kind="after"
                photos={photos}
                label={t("photosAfter", { count: progress.photosAfter, min: minPhotosAfter })}
                disabled={pending}
                uploading={uploading}
                onFiles={onPhotos}
              />
            </>
          )}
          <PhotoConsentQuestion
            answer={progress.photoConsent ?? null}
            locked={progress.photoConsentLocked ?? false}
            disabled={busy}
            onAnswer={(answer) => dispatch({ type: "photoConsent", answer })}
          />
          <Button
            size="touch"
            variant="success"
            className="min-h-[52px]"
            disabled={!ready || busy}
            onClick={() => dispatch({ type: "finish", at: now() })}
          >
            {t("finish")}
          </Button>
          {!ready && (
            <span className="text-center text-xs text-muted-foreground" data-testid="finish-needs">
              {progress.photosAfter < minPhotosAfter
                ? t("finishNeedsPhotos", { min: minPhotosAfter })
                : t("finishNeedsChecklist", { count: missing.length })}
            </span>
          )}
        </>
      )}

      {(progress.status === "awaitingPayment" || progress.status === "paid") && measure}

      {progress.status === "awaitingPayment" && !demo && (
        <PixChargePanel
          pix={progress.pix}
          amountCents={job.amountCents}
          testMode={pixTestMode}
          pending={pending}
          onRenew={() => dispatch({ type: "finish", at: now() })}
        />
      )}

      {progress.status === "awaitingPayment" &&
        demo &&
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

      {progress.status === "paid" && (
        <PaidBlock job={job} progress={progress} dispatch={dispatch} demo={demo} />
      )}

      {progress.status === "awaitingPayment" && !demo && (
        <Button size="touch" variant="outline" onClick={() => dispatch({ type: "next" })}>
          {t("nextJob")}
        </Button>
      )}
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

function PaidBlock({
  job,
  progress,
  dispatch,
  demo,
}: Pick<Props, "job" | "progress" | "dispatch"> & { demo: boolean }) {
  const t = useTranslations("installer");
  const [asking, setAsking] = useState(false);
  const askReview = async () => {
    // The tab opens now, while the tap still counts, so the browser does not block it.
    const tab = window.open("about:blank", "_blank");
    setAsking(true);
    const result = await askReviewFromPhoneAction(job.id).finally(() => setAsking(false));
    if (result.status === "ok") {
      if (tab) tab.location.href = result.waLink;
      else window.open(result.waLink, "_self");
      return;
    }
    tab?.close();
    toast.error(t(result.status === "demo" ? "askReviewDemo" : `askReviewErrors.${result.status}`));
  };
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
      {/* B-26b: the server prepares the PT-BR request with the Google link; the installer sends it. */}
      <Button
        variant="whatsapp"
        size="touch"
        disabled={asking}
        onClick={demo ? () => toast(t("askReviewDemo")) : askReview}
        data-testid="ask-review"
      >
        {t("askReview")}
      </Button>
      <span className="text-center text-xs text-muted-foreground">{t("askReviewHint")}</span>
      <Button size="touch" onClick={() => dispatch({ type: "next" })}>
        {t("nextJob")}
      </Button>
    </>
  );
}
