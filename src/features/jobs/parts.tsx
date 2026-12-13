"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { cities } from "@/demo/company";
import type { JobStatus } from "@/demo/jobs";
import type { AccessStatus, CityId } from "@/demo/types";
import { cn } from "@/lib/utils";

const statusVariant = {
  scheduled: "neutral",
  in_progress: "info",
  awaiting_pix: "warning",
  paid: "success",
} as const;

/** Left border of a job chip by status. */
export const statusBorder: Record<JobStatus, string> = {
  scheduled: "border-l-border-strong",
  in_progress: "border-l-primary",
  awaiting_pix: "border-l-warning",
  paid: "border-l-success",
};

export function JobStatusBadge({ status }: { status: JobStatus }) {
  const t = useTranslations("jobs.status");
  return (
    <Badge variant={statusVariant[status]} data-testid="job-status">
      {t(status)}
    </Badge>
  );
}

const dotColor = { cleared: "bg-success", pending: "bg-warning", house: "bg-muted-foreground/50" } as const;

/** Building access dot on a job chip; the label is read out by screen readers. */
export function AccessDot({ status }: { status: AccessStatus }) {
  const t = useTranslations("installer.access");
  return (
    <span className="inline-flex items-center" title={t(status)}>
      <span className={cn("size-2 rounded-full", dotColor[status])} aria-hidden="true" />
      <span className="sr-only">{t(status)}</span>
    </span>
  );
}

export function cityCode(id: CityId): string {
  return cities.find((c) => c.id === id)?.code ?? id;
}

/** "2 ч 10 мин" / "45 мин". */
export function useDuration(): (minutes: number) => string {
  const t = useTranslations("jobs.detail");
  return (total) => {
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    return hours === 0 ? t("minutesOnly", { minutes }) : t("hours", { hours, minutes });
  };
}
