"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { company } from "@/demo/company";
import type { ScheduledJob } from "@/demo/jobs";
import { AccessBadge } from "@/features/installer/access-badge";
import { formatDayParts } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { jobsOn } from "./logic";
import { cityCode, JobStatusBadge, statusBorder } from "./parts";

interface Props {
  jobs: readonly ScheduledJob[];
  days: readonly string[];
  day: string;
  onDayChange: (day: string) => void;
  freeOn: (day: string) => number;
}

/** Phone day view (S-11): a strip of days, then the day's jobs by time. */
export function DayList({ jobs, days, day, onDayChange, freeOn }: Props) {
  const t = useTranslations("jobs");
  const locale = useLocale();
  const dayJobs = jobsOn(jobs, day);
  const free = freeOn(day);

  return (
    <div className="flex flex-col gap-3" data-testid="day-list">
      <div
        className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1"
        role="tablist"
        aria-label={t("tabs.schedule")}
      >
        {days.map((d) => {
          const { weekday, date } = formatDayParts(d, locale);
          const count = jobsOn(jobs, d).length;
          const active = d === day;
          return (
            <button
              key={d}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onDayChange(d)}
              data-testid="day-tab"
              className={cn(
                "flex min-h-14 min-w-14 flex-none flex-col items-center justify-center rounded-lg border px-2 text-xs",
                active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card",
                !active && d === company.today && "border-primary text-primary",
              )}
            >
              <span className="font-semibold">{weekday}</span>
              <span className="tabular-nums">{date}</span>
              <span
                className={cn(
                  "tabular-nums",
                  active ? "text-primary-foreground/80" : "text-muted-foreground",
                )}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      <p className="text-xs text-muted-foreground" data-testid="day-summary">
        {t("dayCount", { count: dayJobs.length })} · {t("freeSlots", { count: free })}
      </p>

      {dayJobs.length === 0 ? (
        <Card className="items-center p-6 text-sm text-muted-foreground">{t("free")}</Card>
      ) : (
        dayJobs.map((job) => (
          <Link
            key={job.id}
            href={`/jobs/${job.id}`}
            data-testid="day-job"
            className="rounded-xl focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <Card className={cn("flex-row items-center gap-3 border-l-4 p-3", statusBorder[job.status])}>
              <span className="w-12 flex-none text-base font-bold tabular-nums">{job.time}</span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <b className="truncate text-[15px]">
                  {job.clientFirstName} · {job.title[locale]}
                </b>
                <span className="truncate text-[13px] text-muted-foreground">
                  {job.district} · {cityCode(job.cityId)} · {job.orderNumber}
                </span>
                <span className="flex flex-wrap gap-1.5">
                  <JobStatusBadge status={job.status} />
                  <AccessBadge status={job.accessStatus} />
                </span>
              </div>
              <ChevronRight className="size-4 flex-none text-muted-foreground" aria-hidden="true" />
            </Card>
          </Link>
        ))
      )}
    </div>
  );
}
