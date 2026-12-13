"use client";

import { useTranslations } from "next-intl";
import { Card, CardLabel } from "@/components/ui/card";
import { company } from "@/demo/company";
import { backupPolicy, type BackupRun } from "@/demo/backups";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import {
  fullBackupStatus,
  localDate,
  localTime,
  offsiteStatus,
  relativeDay,
  restoreTestStatus,
  toMegabytes,
  walLag,
} from "./logic";

type Tone = "good" | "bad" | "neutral";

interface CardsPolicy {
  fullAt: string;
  alertIfMissingBy: string;
  walMaxLagMinutes: number;
  retention: { daily: number; weekly: number; monthly: number };
}

function StatCard({
  label,
  value,
  sub,
  tone,
  testId,
}: {
  label: string;
  value: string;
  sub: string;
  tone: Tone;
  testId: string;
}) {
  return (
    <Card className="gap-1 p-4" data-testid={testId} data-tone={tone}>
      <CardLabel>{label}</CardLabel>
      <span className="text-xl font-bold tabular-nums">{value}</span>
      <span
        className={cn(
          "text-[13px]",
          tone === "good" && "text-success",
          tone === "bad" && "text-destructive",
          tone === "neutral" && "text-muted-foreground",
        )}
      >
        {sub}
      </span>
    </Card>
  );
}

/** dd/MM of an ISO date. */
function shortDate(isoDate: string): string {
  return formatDate(isoDate).slice(0, 5);
}

/**
 * The four backup cards of docs/mockups/Log.dc.html (docs/BACKEND.md §9 UI):
 * last full copy, WAL lag, last restore test, offsite copy. Settings →
 * Резервные копии (A-27) shows the same cards.
 */
export function BackupCards({
  runs,
  now = company.now,
  policy = backupPolicy,
}: {
  /** From `backupRunsFor(role)` (src/features/reports/journal-access.ts). */
  runs: readonly BackupRun[];
  now?: string;
  /** Schedule and retention; Settings passes the owner's edits (`policyWith`). */
  policy?: CardsPolicy;
}) {
  const t = useTranslations("backups");
  const today = localDate(now);

  const full = fullBackupStatus(runs, now, policy.alertIfMissingBy);
  let fullValue = t("full.none");
  if (full.run) {
    const day = localDate(full.run.startedAt);
    const time = localTime(full.run.startedAt);
    const rel = relativeDay(day, today);
    fullValue = rel === "date" ? t("full.date", { date: shortDate(day), time }) : t(`full.${rel}`, { time });
  }
  const fullSub =
    full.state === "ok" && full.run?.sizeBytes !== undefined
      ? t(full.run.checksumOk ? "full.okChecked" : "full.ok", { size: toMegabytes(full.run.sizeBytes) })
      : full.state === "pending"
        ? t("full.pending", { time: policy.fullAt })
        : t(full.state === "late" ? "full.late" : "full.failed", { time: policy.alertIfMissingBy });

  const wal = walLag(runs, now, policy.walMaxLagMinutes);
  const restore = restoreTestStatus(runs, now);
  const offsite = offsiteStatus(runs, now);
  const { daily, weekly, monthly } = policy.retention;

  return (
    <section
      aria-label={t("label")}
      className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      data-testid="backup-cards"
    >
      <StatCard
        testId="backup-full"
        label={t("full.label")}
        value={fullValue}
        sub={fullSub}
        tone={full.state === "ok" ? "good" : full.state === "pending" ? "neutral" : "bad"}
      />
      <StatCard
        testId="backup-wal"
        label={t("wal.label")}
        value={wal ? t("wal.value", { minutes: wal.minutes }) : "—"}
        sub={wal ? t(wal.ok ? "wal.ok" : "wal.bad", { max: policy.walMaxLagMinutes }) : t("wal.none")}
        tone={wal?.ok ? "good" : "bad"}
      />
      <StatCard
        testId="backup-restore"
        label={t("restore.label")}
        value={restore.run ? shortDate(localDate(restore.run.startedAt)) : "—"}
        sub={
          !restore.run
            ? t("restore.never")
            : restore.failed
              ? t("restore.failed")
              : restore.overdue
                ? t("restore.overdue")
                : t("restore.ok", { next: shortDate(restore.next!) })
        }
        tone={restore.overdue ? "bad" : "good"}
      />
      <StatCard
        testId="backup-offsite"
        label={t("offsite.label")}
        value={offsite.ok ? t("offsite.encrypted") : t("offsite.unchecked")}
        sub={t("offsite.retention", { daily, weekly, monthly })}
        tone={offsite.ok ? "neutral" : "bad"}
      />
    </section>
  );
}
