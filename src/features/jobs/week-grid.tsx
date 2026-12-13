"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { company, people } from "@/demo/company";
import { jobsWeek, type ScheduledJob } from "@/demo/jobs";
import type { Person } from "@/demo/types";
import { formatDayParts } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { jobsOn, weekLoad } from "./logic";
import { AccessDot, cityCode, statusBorder } from "./parts";

export const installers: readonly Person[] = people.filter((p) => p.role === "installer");

interface Props {
  /** Jobs after the city filter. */
  jobs: readonly ScheduledJob[];
  /** All jobs, for the per-installer load. */
  allJobs: readonly ScheduledJob[];
  days: readonly string[];
}

export function JobChip({ job }: { job: ScheduledJob }) {
  const locale = useLocale();
  return (
    <Link
      href={`/jobs/${job.id}`}
      data-testid="job-chip"
      className={cn(
        "flex flex-col gap-0.5 rounded-md border border-l-4 border-border bg-card px-2 py-1.5 text-left text-xs shadow-xs transition-colors hover:bg-surface focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
        statusBorder[job.status],
      )}
    >
      <span className="flex items-center justify-between gap-1 tabular-nums text-muted-foreground">
        <span>
          {job.time} · {cityCode(job.cityId)}
        </span>
        <AccessDot status={job.accessStatus} />
      </span>
      <b className="truncate text-[13px] font-semibold text-ink">{job.clientFirstName}</b>
      <span className="truncate text-muted-foreground">{job.title[locale]}</span>
    </Link>
  );
}

/** Desktop week grid (S-11): rows = installers, columns = days, cells = job chips. */
export function WeekGrid({ jobs, allJobs, days }: Props) {
  const t = useTranslations("jobs");
  const locale = useLocale();
  const columns = `160px repeat(${days.length}, minmax(0, 1fr))`;

  return (
    <div className="overflow-x-auto" data-testid="week-grid">
      <div
        className="grid min-w-[880px] gap-px overflow-hidden rounded-lg border border-border bg-border"
        style={{ gridTemplateColumns: columns }}
      >
        <div className="bg-surface px-3 py-2 text-xs font-semibold text-muted-foreground">
          {t("installer")}
        </div>
        {days.map((day) => {
          const { weekday, date } = formatDayParts(day, locale);
          const isToday = day === company.today;
          const booked = jobsOn(allJobs, day).length;
          return (
            <div
              key={day}
              className={cn("flex flex-col bg-surface px-2 py-2", isToday && "bg-accent")}
              data-testid="week-day"
              aria-current={isToday ? "date" : undefined}
            >
              <span className={cn("text-sm font-semibold", isToday && "text-primary")}>
                {weekday} {date}
              </span>
              <span className="text-xs text-muted-foreground">
                {t("dayLoad", { booked, total: jobsWeek.slotsPerDay * installers.length })}
              </span>
            </div>
          );
        })}
        {installers.map((person) => {
          const mine = allJobs.filter((j) => j.installerId === person.id);
          const load = weekLoad(mine, 1, days);
          return (
            <div key={person.id} className="contents">
              <div className="flex flex-col gap-0.5 bg-card px-3 py-2">
                <b className="text-sm">{person.displayName[locale]}</b>
                <span className="text-xs text-muted-foreground">
                  {t("kpi.loadSub", { booked: load.booked, total: load.total })}
                </span>
              </div>
              {days.map((day) => {
                const dayJobs = jobsOn(jobs, day, person.id);
                return (
                  <div
                    key={day}
                    className={cn(
                      "flex min-h-28 flex-col gap-1.5 bg-card p-1.5",
                      day === company.today && "bg-accent/40",
                    )}
                  >
                    {dayJobs.length === 0 ? (
                      <span className="m-auto text-xs text-muted-foreground">{t("free")}</span>
                    ) : (
                      dayJobs.map((job) => <JobChip key={job.id} job={job} />)
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
