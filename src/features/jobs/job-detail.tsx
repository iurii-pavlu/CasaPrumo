"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft, Camera, Check, Circle } from "lucide-react";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { installerStock } from "@/demo/installer";
import { checklistItems, type ScheduledJob } from "@/demo/jobs";
import { AccessBadge } from "@/features/installer/access-badge";
import { formatDayParts } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ReassignDialog, RescheduleDialog, useWhen } from "./job-dialogs";
import { canChange, minutesBetweenTimes, orderHref } from "./logic";
import { cityCode, JobStatusBadge, useDuration } from "./parts";
import { useJobsData } from "./jobs-context";
import { useJobs } from "./use-jobs";

function Row({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border pb-2 text-sm last:border-b-0 last:pb-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

/**
 * One kind of photo on the job card. With the database the stored photos show
 * as thumbnails that open the full picture (B-21b); a count with no file
 * behind it (the demo, or counted before uploads existed) stays a camera tile.
 */
function Photos({
  jobId,
  kind,
  count,
  ids = [],
}: {
  jobId: string;
  kind: "before" | "after";
  count: number;
  ids?: readonly string[];
}) {
  const t = useTranslations("jobs.detail");
  const placeholders = Math.max(0, count - ids.length);
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted-foreground" data-testid={`photos-${kind}`}>
        {kind === "before" ? t("photosBefore", { count }) : t("photosAfter", { count })}
      </span>
      <div className="flex flex-wrap gap-1.5">
        {ids.map((id, i) => {
          const src = `/api/jobs/${jobId}/photos/${id}`;
          return (
            <a
              key={id}
              href={src}
              target="_blank"
              rel="noopener"
              className="block size-14 overflow-hidden rounded-md bg-surface"
              data-testid={`job-photo-${kind}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- a private photo from our own route, not a static asset */}
              <img
                src={`${src}?size=thumb`}
                alt={t("photoStored", { kind: t(kind), index: i + 1 })}
                loading="lazy"
                className="size-full object-cover"
              />
            </a>
          );
        })}
        {Array.from({ length: placeholders }, (_, i) => (
          <span
            key={`placeholder-${i}`}
            role="img"
            aria-label={t("photoAlt", { kind: t(kind), index: ids.length + i + 1 })}
            className="flex size-14 items-center justify-center rounded-md bg-surface text-muted-foreground"
          >
            <Camera className="size-4" aria-hidden="true" />
          </span>
        ))}
      </div>
    </div>
  );
}

/** Job card for the owner (S-12): order, brief, progress, photos, Pix, review, consumables. */
export function JobDetail({ id }: { id: string }) {
  const t = useTranslations("jobs.detail");
  const tJobs = useTranslations("jobs");
  const tChecklist = useTranslations("installer.checklist");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const duration = useDuration();
  const when = useWhen();
  const { people, orderNumbers } = useJobsData();
  const { jobs, move } = useJobs();
  const [dialog, setDialog] = useState<"reschedule" | "reassign" | null>(null);
  const job = jobs.find((j) => j.id === id) as ScheduledJob;

  const { weekday, date } = formatDayParts(job.date, locale);
  const installer = people.find((p) => p.id === job.installerId);
  const changeable = canChange(job);
  const orderLink = orderHref(job.orderNumber, orderNumbers);
  const worked = job.startedAt && job.finishedAt ? minutesBetweenTimes(job.startedAt, job.finishedAt) : null;

  const pix =
    job.status === "paid" && job.paidAt
      ? t("pixPaid", { time: job.paidAt })
      : job.status === "awaiting_pix"
        ? t("pixWaiting")
        : t("pixLater");
  const review =
    job.review === "sent" && job.reviewSentAt
      ? t("reviewSent", { time: job.reviewSentAt })
      : t("reviewLater");

  const skeleton = (
    <div className="grid gap-4 lg:grid-cols-3">
      <SkeletonBlock className="h-64" />
      <SkeletonBlock className="h-64" />
      <SkeletonBlock className="h-64" />
    </div>
  );

  return (
    <ScreenState skeleton={skeleton} empty={{ text: tJobs("empty") }} errorText={tJobs("error")}>
      <div className="flex flex-col gap-4" data-testid="job-detail">
        <div className="flex flex-col gap-2">
          <Link
            href="/jobs"
            className="inline-flex min-h-11 items-center gap-1.5 self-start text-sm text-primary hover:underline md:min-h-8"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            {t("back")}
          </Link>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h1 className="text-xl font-bold">
              {job.orderNumber} · {job.clientFirstName}
            </h1>
            <JobStatusBadge status={job.status} />
            <DiscussButton topic={`${job.orderNumber} · ${job.clientFirstName}`} />
          </div>
          <p className="text-sm text-ink-soft" data-testid="job-when">
            {weekday} {date} · {job.time} · {job.district}, {tCities(job.cityId)} ·{" "}
            {installer?.displayName[locale]}
          </p>
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-3">
          <div className="flex flex-col gap-4">
            <Card className="gap-3 p-4">
              <CardLabel>{t("order")}</CardLabel>
              <dl className="flex flex-col gap-2">
                <Row label={t("work")}>{job.title[locale]}</Row>
                <Row label={t("place")}>{job.place}</Row>
                <Row label={t("district")}>
                  {job.district} · {cityCode(job.cityId)}
                </Row>
                <Row label={t("amount")} testId="job-amount">
                  {formatMoney(job.amountCents)}
                </Row>
              </dl>
              <AccessBadge status={job.accessStatus} />
            </Card>
            <Card className="gap-3 p-4" data-testid="job-brief">
              <CardLabel>{t("brief")}</CardLabel>
              <dl className="flex flex-col gap-2">
                <Row label={t("service")}>{job.brief.service[locale]}</Row>
                <Row label={t("surface")}>{job.brief.surface[locale]}</Row>
                <Row label={t("anchors")}>{job.brief.anchors[locale]}</Row>
              </dl>
            </Card>
          </div>

          <div className="flex flex-col gap-4">
            <Card className="gap-3 p-4" data-testid="job-progress">
              <CardLabel>{t("progress")}</CardLabel>
              <dl className="flex flex-col gap-2">
                <Row label={t("planned")}>
                  {t("plannedValue", { time: job.time, duration: duration(job.plannedMinutes) })}
                </Row>
                <Row label={t("started")} testId="job-started">
                  {job.startedAt ?? t("notYet")}
                </Row>
                <Row label={t("finished")} testId="job-finished">
                  {job.finishedAt ?? t("notYet")}
                </Row>
                <Row label={t("duration")} testId="job-duration">
                  {worked === null ? t("notYet") : duration(worked)}
                </Row>
              </dl>
              <CardLabel className="mt-1">{t("checklist")}</CardLabel>
              <ul className="flex flex-col gap-1.5 text-sm" data-testid="job-checklist">
                {checklistItems.map((item) => {
                  const done = job.checklistDone.includes(item);
                  return (
                    <li
                      key={item}
                      className={cn("flex items-center gap-2", !done && "text-muted-foreground")}
                    >
                      {done ? (
                        <Check className="size-4 text-success" aria-hidden="true" />
                      ) : (
                        <Circle className="size-4" aria-hidden="true" />
                      )}
                      {tChecklist(item)}
                    </li>
                  );
                })}
              </ul>
            </Card>
            <Card className="gap-3 p-4">
              <CardLabel>{t("photos")}</CardLabel>
              {job.photos.before + job.photos.after === 0 ? (
                <p className="text-sm text-muted-foreground">{t("noPhotos")}</p>
              ) : (
                <>
                  <Photos jobId={job.id} kind="before" count={job.photos.before} ids={job.photoIds?.before} />
                  <Photos jobId={job.id} kind="after" count={job.photos.after} ids={job.photoIds?.after} />
                </>
              )}
            </Card>
          </div>

          <div className="flex flex-col gap-4">
            <Card className="gap-3 p-4">
              <CardLabel>{t("payment")}</CardLabel>
              <dl className="flex flex-col gap-2">
                <Row label={t("pix")} testId="job-pix">
                  {pix}
                </Row>
                <Row label={t("review")} testId="job-review">
                  {review}
                </Row>
              </dl>
            </Card>
            <Card className="gap-3 p-4" data-testid="job-consumables">
              <CardLabel>{t("consumables")}</CardLabel>
              {job.consumables.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("noConsumables")}</p>
              ) : (
                <dl className="flex flex-col gap-2">
                  {job.consumables.map((c) => {
                    const item = installerStock.find((s) => s.id === c.itemId);
                    if (!item) return null;
                    return (
                      <Row key={c.itemId} label={item.name[locale]}>
                        {c.qty} {item.unit[locale]}
                      </Row>
                    );
                  })}
                </dl>
              )}
            </Card>
            <Card className="gap-2 p-4">
              <CardLabel>{t("actions")}</CardLabel>
              <div className="flex flex-col gap-2">
                <Button variant="outline" disabled={!changeable} onClick={() => setDialog("reschedule")}>
                  {t("reschedule")}
                </Button>
                <Button variant="outline" disabled={!changeable} onClick={() => setDialog("reassign")}>
                  {t("reassign")}
                </Button>
                {orderLink && (
                  <Button variant="ghost" asChild>
                    <Link href={orderLink} data-testid="job-open-order">
                      {t("openOrder")}
                    </Link>
                  </Button>
                )}
              </div>
              {!changeable && <p className="text-xs text-muted-foreground">{t("locked")}</p>}
            </Card>
          </div>
        </div>
      </div>

      <RescheduleDialog
        job={dialog === "reschedule" ? job : null}
        jobs={jobs}
        onClose={() => setDialog(null)}
        onConfirm={(newDate, time) => {
          move(job.id, { date: newDate, time, installerId: job.installerId });
          setDialog(null);
          toast(tJobs("rescheduleDialog.done", { number: job.orderNumber, when: when(newDate, time) }));
        }}
      />
      <ReassignDialog
        job={dialog === "reassign" ? job : null}
        jobs={jobs}
        onClose={() => setDialog(null)}
        onConfirm={(installerId) => {
          move(job.id, { date: job.date, time: job.time, installerId });
          setDialog(null);
          const name = people.find((p) => p.id === installerId)?.displayName[locale] ?? "";
          toast(tJobs("reassignDialog.done", { number: job.orderNumber, name }));
        }}
      />
    </ScreenState>
  );
}
