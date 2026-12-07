"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { CircleCheck } from "lucide-react";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { Badge } from "@/components/ui/badge";
import { installerJobsToday, installerProfile } from "@/demo/installer";
import { formatMoney } from "@/lib/format";
import { AccessBadge } from "./access-badge";
import { CurrentJobCard } from "./current-job-card";
import { useWorkday } from "./workday-context";

/** "Hoje": the day route with the current job on top (S-26, docs/mockups/Workshop.dc.html). */
export function TodayView() {
  const t = useTranslations("installer");
  const pixError = useSearchParams().get("pix") === "error";
  const { state, dispatch } = useWorkday();
  const jobs = installerJobsToday;
  const current = jobs.find((j) => j.id === state.currentId);
  const later = jobs.filter((j) => j.id !== state.currentId && state.jobs[j.id].status !== "paid");
  const done = jobs.filter((j) => j.id !== state.currentId && state.jobs[j.id].status === "paid");
  const { target } = installerProfile.monthlyTarget;
  const pct = Math.min(100, Math.round((state.doneThisMonth / target) * 100));

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-3">
          <SkeletonBlock className="h-6 w-40" />
          <SkeletonBlock className="h-96" />
          <SkeletonBlock className="h-16" />
        </div>
      }
      empty={{ text: t("emptyToday"), action: { label: t("nav.agenda") } }}
      isEmpty={jobs.length === 0}
      errorText={t("offline")}
    >
      <div className="flex items-baseline justify-between">
        <h1 className="text-lg font-bold">{t("todayTitle", { count: jobs.length })}</h1>
        <span className="text-xs text-muted-foreground">{t("routeHint")}</span>
      </div>

      {current ? (
        <CurrentJobCard
          key={current.id}
          job={current}
          progress={state.jobs[current.id]}
          position={jobs.indexOf(current) + 1}
          total={jobs.length}
          dispatch={dispatch}
          pixError={pixError}
        />
      ) : (
        <div
          data-testid="day-done"
          className="flex flex-col gap-1 rounded-[14px] bg-success-soft p-4 text-success-ink"
        >
          <b className="text-base font-bold">{t("dayDone")}</b>
          <span className="text-[13px]">{t("dayDoneHint")}</span>
          <Link href="/m/agenda" className="mt-1 text-[13px] font-semibold underline">
            {t("nav.agenda")}
          </Link>
        </div>
      )}

      {later.length > 0 && (
        <>
          <span className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
            {t("later")}
          </span>
          {later.map((job) => (
            <div
              key={job.id}
              className="flex justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-3 text-[13px]"
            >
              <span>
                <b className="font-semibold">
                  {job.scheduledTime} · {job.clientFirstName}
                </b>
                <br />
                <span className="text-muted-foreground">{job.summary}</span>
              </span>
              <span className="self-center">
                <AccessBadge status={job.accessStatus} />
              </span>
            </div>
          ))}
        </>
      )}

      {done.length > 0 && (
        <>
          <span className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
            {t("done")}
          </span>
          {done.map((job) => (
            <div
              key={job.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-3 text-[13px]"
            >
              <span className="flex items-center gap-2">
                <CircleCheck className="size-4 text-success" aria-hidden="true" />
                <b className="font-semibold">
                  {job.scheduledTime} · {job.clientFirstName}
                </b>
              </span>
              <Badge variant="success">{formatMoney(job.amountCents)}</Badge>
            </div>
          ))}
        </>
      )}

      <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-card px-3.5 py-3 text-[13px]">
        <div className="flex justify-between">
          <b className="font-semibold">
            {t("monthlyTarget", { grade: t(`grades.${installerProfile.grade}`) })}
          </b>
          <span className="text-muted-foreground" data-testid="monthly-target">
            {t("monthlyTargetValue", { done: state.doneThisMonth, target })}
          </span>
        </div>
        <div
          className="h-2 rounded bg-[#E6EAEE]"
          role="progressbar"
          aria-label={t("monthlyTarget", { grade: t(`grades.${installerProfile.grade}`) })}
          aria-valuemin={0}
          aria-valuemax={target}
          aria-valuenow={state.doneThisMonth}
        >
          <div className="h-2 rounded bg-gold" style={{ width: `${pct}%` }} />
        </div>
      </div>
    </ScreenState>
  );
}
