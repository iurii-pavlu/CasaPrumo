"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { BackupCards } from "@/features/backups/backup-cards";
import { localDate, localTime, toMegabytes } from "@/features/backups/logic";
import {
  alertTime,
  defaultBackupSettings,
  fullBackupTimes,
  policyWith,
  recentRuns,
  recordRestoreTest,
  retentionLimits,
  runSeconds,
  saveBackupSettings,
  validateBackupSettings,
  type BackupSettings,
  type RetentionKey,
  type SettingsErrors,
} from "@/features/backups/policy";
import { backupRunsFor } from "@/features/reports/journal-access";
import { backupPolicy, type BackupRun } from "@/demo/backups";
import { company } from "@/demo/company";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./confirm-dialog";

/** How long the simulated restore test shows as running. */
const RESTORE_MS = 1200;

const fieldClass = "min-h-11 rounded-md border border-input bg-card px-2.5 text-[13px] text-ink md:min-h-9";
const retentionKeys: readonly RetentionKey[] = ["daily", "weekly", "monthly"];

const dayMonth = (instant: string) => formatDate(localDate(instant)).slice(0, 5);

/** Id of a new run in the demo; Phase B uses the database id. */
function newRunId(): string {
  return `br-demo-${Date.now().toString(36)}`;
}

/**
 * Settings → «Резервные копии» (S-24 `GUESS`, docs/BACKEND.md §9): the same
 * four cards as Reports, the schedule and retention the owner may change,
 * an on-demand restore test into a scratch database, and the latest runs.
 * Runs are read through `backupRunsFor(role)` and only ever appended to.
 */
export function BackupsTab() {
  const t = useTranslations("backupSettings");
  const [role] = useDemoRole();
  const now = company.now;
  // Seed runs come through the role check; runs added here (restore tests) are appended after them.
  const base = backupRunsFor(role);
  const [added, setAdded] = useState<readonly BackupRun[]>([]);
  const runs = useMemo(() => (base.length > 0 ? [...base, ...added] : base), [base, added]);
  const [settings, setSettings] = useState<BackupSettings>(defaultBackupSettings);
  const [draft, setDraft] = useState<BackupSettings>(defaultBackupSettings);
  const [errors, setErrors] = useState<SettingsErrors>({});
  const [confirming, setConfirming] = useState(false);
  const [testing, setTesting] = useState(false);

  const lastFull = recentRuns(runs, runs.length).find((r) => r.kind === "full" && r.status === "ok");

  useEffect(() => {
    if (!testing || !lastFull) return;
    const timer = setTimeout(() => {
      setAdded(recordRestoreTest(role, runs, now, newRunId()).slice(base.length));
      setTesting(false);
      toast(t("restore.done", { date: dayMonth(lastFull.startedAt) }));
    }, RESTORE_MS);
    return () => clearTimeout(timer);
  }, [testing, lastFull, role, runs, base.length, now, t]);

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const found = validateBackupSettings(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const result = saveBackupSettings(role, settings, draft);
    setSettings(result.settings);
    toast(result.changed ? t("schedule.saved") : t("schedule.unchanged"));
  };

  const setRetention = (key: RetentionKey, value: string) =>
    setDraft((d) => ({ ...d, retention: { ...d.retention, [key]: value === "" ? NaN : Number(value) } }));

  const errorText = (key: keyof SettingsErrors) => {
    const error = errors[key];
    if (!error) return null;
    if (error === "time") return t("schedule.errors.time");
    const limits = retentionLimits[key as RetentionKey];
    return error === "tooFew"
      ? t("schedule.errors.tooFew", { min: limits.min })
      : t("schedule.errors.tooMany", { max: limits.max });
  };

  const duration = (run: BackupRun) => {
    const seconds = runSeconds(run);
    if (seconds === null || seconds === 0) return "—";
    return seconds >= 60
      ? t("runs.minutes", { n: Math.round(seconds / 60) })
      : t("runs.seconds", { n: seconds });
  };

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-4">
          <SkeletonBlock className="h-28" />
          <SkeletonBlock className="h-72" />
        </div>
      }
      empty={{ text: t("restore.noCopy") }}
      isEmpty={runs.length === 0}
    >
      <div className="flex flex-col gap-4" data-testid="backups-tab">
        <BackupCards runs={runs} now={now} policy={policyWith(settings)} />

        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(340px,1fr)]">
          <Card className="gap-3 p-4 text-[13px]" data-testid="backup-schedule">
            <h1 className="text-lg font-bold">{t("schedule.title")}</h1>
            <form className="flex flex-col gap-3" onSubmit={save} noValidate>
              <label className="flex flex-wrap items-center gap-2">
                <span>{t("schedule.fullAt")}</span>
                <select
                  className={fieldClass}
                  value={draft.fullAt}
                  onChange={(e) => setDraft((d) => ({ ...d, fullAt: e.target.value }))}
                >
                  {fullBackupTimes.map((time) => (
                    <option key={time} value={time}>
                      {time}
                    </option>
                  ))}
                </select>
              </label>
              {errorText("fullAt") && <span className="text-destructive">{errorText("fullAt")}</span>}
              <ul className="flex list-disc flex-col gap-1.5 pl-5 text-ink-soft">
                <li data-testid="backup-alert-time">
                  {t("schedule.alert", { time: alertTime(draft.fullAt) })}
                </li>
                <li>{t("schedule.wal", { minutes: backupPolicy.walMaxLagMinutes })}</li>
                <li>{t("schedule.files")}</li>
                <li>{t("schedule.offsite")}</li>
              </ul>
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1.5">
                  <CardLabel>{t("schedule.retention")}</CardLabel>
                </legend>
                <div className="flex flex-wrap gap-3">
                  {retentionKeys.map((key) => (
                    <label key={key} className="flex flex-col gap-1">
                      <span>{t(`schedule.${key}`)}</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={retentionLimits[key].min}
                        max={retentionLimits[key].max}
                        value={Number.isNaN(draft.retention[key]) ? "" : draft.retention[key]}
                        onChange={(e) => setRetention(key, e.target.value)}
                        aria-invalid={errors[key] ? true : undefined}
                        className={cn(fieldClass, "w-28 tabular-nums", errors[key] && "border-destructive")}
                      />
                      {errorText(key) && <span className="text-destructive">{errorText(key)}</span>}
                    </label>
                  ))}
                </div>
                <span className="text-[12.5px] text-ink-soft">
                  {t("schedule.limits", {
                    daily: retentionLimits.daily.min,
                    weekly: retentionLimits.weekly.min,
                    monthly: retentionLimits.monthly.min,
                  })}
                </span>
              </fieldset>
              <div>
                <Button type="submit" className="min-h-11">
                  {t("schedule.save")}
                </Button>
              </div>
            </form>
          </Card>

          <Card className="gap-3 p-4 text-[13px]" data-testid="restore-test">
            <b className="text-[15px] font-bold">{t("restore.title")}</b>
            <p className="text-ink-soft">{t("restore.body")}</p>
            <div>
              <Button
                variant="outline"
                className="min-h-11"
                disabled={testing || !lastFull}
                onClick={() => setConfirming(true)}
              >
                {t("restore.run")}
              </Button>
            </div>
            {testing && (
              <span role="status" className="text-ink-soft">
                {t("restore.running")}
              </span>
            )}
            {!lastFull && <span className="text-destructive">{t("restore.noCopy")}</span>}
          </Card>
        </div>

        <Card className="gap-0 overflow-hidden py-0" data-testid="backup-runs">
          <div className="border-b border-border px-4 py-3.5">
            <b className="text-[15px] font-bold">{t("runs.title")}</b>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-[13px]">
              <thead>
                <tr className="text-left text-[11px] tracking-[0.04em] text-muted-foreground uppercase">
                  <th scope="col" className="px-4 py-2.5 font-semibold">
                    {t("runs.cols.when")}
                  </th>
                  <th scope="col" className="px-2 py-2.5 font-semibold">
                    {t("runs.cols.kind")}
                  </th>
                  <th scope="col" className="px-2 py-2.5 font-semibold">
                    {t("runs.cols.where")}
                  </th>
                  <th scope="col" className="px-2 py-2.5 font-semibold">
                    {t("runs.cols.size")}
                  </th>
                  <th scope="col" className="px-2 py-2.5 font-semibold">
                    {t("runs.cols.duration")}
                  </th>
                  <th scope="col" className="py-2.5 pr-4 pl-2 font-semibold">
                    {t("runs.cols.result")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {recentRuns(runs).map((run, i) => (
                  <tr key={run.id} className={cn("border-t border-border", i % 2 === 1 && "bg-[#FAFBFC]")}>
                    <th scope="row" className="px-4 py-2.5 text-left font-semibold whitespace-nowrap">
                      {dayMonth(run.startedAt)} {localTime(run.startedAt)}
                    </th>
                    <td className="px-2 py-2.5">{t(`runs.kinds.${run.kind}`)}</td>
                    <td className="px-2 py-2.5 text-ink-soft">{t(`runs.locations.${run.location}`)}</td>
                    <td className="px-2 py-2.5 tabular-nums">
                      {run.sizeBytes === undefined
                        ? "—"
                        : t("runs.sizeMb", { size: toMegabytes(run.sizeBytes) })}
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap">{duration(run)}</td>
                    <td
                      className={cn(
                        "py-2.5 pr-4 pl-2 font-semibold",
                        run.status === "ok" && "text-success",
                        run.status === "failed" && "text-destructive",
                      )}
                    >
                      {t(`runs.statuses.${run.status}`)}
                      {run.checksumOk && (
                        <span className="font-normal text-ink-soft"> · {t("runs.checksum")}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-border px-4 py-3 text-[12.5px] text-ink-soft">{t("runs.footnote")}</p>
        </Card>
      </div>

      <ConfirmDialog
        open={confirming}
        title={t("restore.confirmTitle")}
        body={
          lastFull
            ? t("restore.confirmBody", {
                date: dayMonth(lastFull.startedAt),
                time: localTime(lastFull.startedAt),
              })
            : ""
        }
        confirmLabel={t("restore.confirm")}
        cancelLabel={t("restore.cancel")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          setTesting(true);
        }}
      />
    </ScreenState>
  );
}
