/**
 * Backup status rules of docs/BACKEND.md §9, shared by Reports (S-21) and
 * Settings → Резервные копии (A-27). Pure functions over `backup_runs`.
 */
import { backupPolicy, type BackupRun } from "@/demo/backups";

const TIME_ZONE = "America/Sao_Paulo";

/** YYYY-MM-DD of an instant in São Paulo time. */
export function localDate(instant: string | Date): string {
  const date = typeof instant === "string" ? new Date(instant) : instant;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** HH:mm of an instant in São Paulo time. */
export function localTime(instant: string | Date): string {
  const date = typeof instant === "string" ? new Date(instant) : instant;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

function latest(runs: readonly BackupRun[], pick: (r: BackupRun) => boolean): BackupRun | undefined {
  return runs.filter(pick).reduce<BackupRun | undefined>((best, r) => {
    if (!best) return r;
    return new Date(r.startedAt) > new Date(best.startedAt) ? r : best;
  }, undefined);
}

export type FullBackupState = "ok" | "pending" | "late" | "failed";

/**
 * The nightly full backup (§9): `ok` when today's run succeeded, `failed`
 * when today's latest run failed, `late` when there is no success by 04:00
 * (the alert time; the owner may move it with the backup time), `pending`
 * before it. `run` is the last successful copy.
 */
export function fullBackupStatus(
  runs: readonly BackupRun[],
  now: string,
  alertIfMissingBy: string = backupPolicy.alertIfMissingBy,
): { state: FullBackupState; run?: BackupRun } {
  const today = localDate(now);
  const lastOk = latest(runs, (r) => r.kind === "full" && r.status === "ok");
  const todayLatest = latest(runs, (r) => r.kind === "full" && localDate(r.startedAt) === today);
  if (todayLatest?.status === "ok") return { state: "ok", run: todayLatest };
  if (todayLatest?.status === "failed") return { state: "failed", run: lastOk };
  const late = localTime(now) >= alertIfMissingBy;
  return { state: late ? "late" : "pending", run: lastOk };
}

/**
 * WAL lag: whole minutes since the last archived segment. `null` when WAL
 * archiving has never run; `ok` is false above the policy limit (alert).
 */
export function walLag(
  runs: readonly BackupRun[],
  now: string,
  maxLagMinutes: number = backupPolicy.walMaxLagMinutes,
): { minutes: number; ok: boolean } | null {
  const last = latest(runs, (r) => r.kind === "wal" && r.status === "ok");
  if (!last) return null;
  const at = new Date(last.finishedAt ?? last.startedAt);
  const minutes = Math.max(0, Math.floor((new Date(now).getTime() - at.getTime()) / 60_000));
  return { minutes, ok: minutes <= maxLagMinutes };
}

/** First Sunday of the month after `isoDate` ("2026-12-06" → "2027-01-03"). */
export function nextFirstSunday(isoDate: string): string {
  const [y, m] = isoDate.split("-").map(Number);
  const first = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1));
  const offset = (7 - first.getUTCDay()) % 7;
  first.setUTCDate(1 + offset);
  return first.toISOString().slice(0, 10);
}

/**
 * Last restore test and when the next one is due (monthly, first Sunday).
 * `failed` when the last test did not pass; `overdue` when it failed or the
 * next first Sunday has gone by. Either one makes the card red.
 */
export function restoreTestStatus(
  runs: readonly BackupRun[],
  now: string,
): { run?: BackupRun; next?: string; failed: boolean; overdue: boolean } {
  const run = latest(runs, (r) => r.kind === "restore_test");
  if (!run) return { failed: false, overdue: true };
  const next = nextFirstSunday(localDate(run.startedAt));
  const failed = run.status === "failed";
  return { run, next, failed, overdue: run.status !== "ok" || localDate(now) > next };
}

/** Whether today's offsite check (checksum, size, presence) passed. */
export function offsiteStatus(runs: readonly BackupRun[], now: string): { ok: boolean; run?: BackupRun } {
  const run = latest(runs, (r) => r.kind === "verify");
  const ok =
    run !== undefined &&
    run.status === "ok" &&
    run.checksumOk === true &&
    localDate(run.startedAt) === localDate(now);
  return { ok, run };
}

/** Whole mebibytes for the cards, e.g. 148897792 → 142. */
export function toMegabytes(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

/** How the card names a day relative to the anchor date. */
export function relativeDay(isoDate: string, today: string): "today" | "yesterday" | "date" {
  if (isoDate === today) return "today";
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10) === isoDate ? "yesterday" : "date";
}
