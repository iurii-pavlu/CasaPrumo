/**
 * Settings → «Резервные копии» (S-24, A-27): the backup schedule and retention
 * the owner may change, and the on-demand restore test (docs/BACKEND.md §9).
 * Pure functions; every change checks `canEditSettings` (owner only) itself.
 *
 * Backup runs are append-only: a restore test adds a new record and never
 * changes or removes an old one. There is no delete and no restore of the
 * live database from the panel; a real restore follows RUNBOOK_RESTORE.md.
 */
import { canEditSettings } from "@/lib/permissions";
import type { Role } from "@/demo/types";
import { backupPolicy, type BackupRun } from "@/demo/backups";

/** The editable part of the policy. */
export interface BackupSettings {
  /** Nightly full backup, HH:mm São Paulo time. */
  fullAt: string;
  retention: { daily: number; weekly: number; monthly: number };
}

/**
 * Night hours offered for the full backup; the alert fires one hour later.
 * The latest is 03:00 so that the backup and its 04:00 alert are done before
 * the night reboot (04:15) and the update check (04:30) on the same server.
 */
export const fullBackupTimes = ["00:00", "01:00", "02:00", "03:00"] as const;

/** BACKEND §9 sets 7 daily, 4 weekly, 12 monthly: the panel may keep more, never fewer. */
export const retentionLimits = {
  daily: { min: 7, max: 30 },
  weekly: { min: 4, max: 12 },
  monthly: { min: 12, max: 60 },
} as const;

export const defaultBackupSettings: BackupSettings = {
  fullAt: backupPolicy.fullAt,
  retention: { ...backupPolicy.retention },
};

/** "03:00" → "04:00": no successful full backup by then raises the alert (§9). */
export function alertTime(fullAt: string): string {
  const [h, m] = fullAt.split(":").map(Number);
  return `${String((h + 1) % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** The policy shape the backup cards read, with the owner's settings applied. */
export function policyWith(settings: BackupSettings): {
  fullAt: string;
  alertIfMissingBy: string;
  walMaxLagMinutes: number;
  retention: BackupSettings["retention"];
} {
  return {
    fullAt: settings.fullAt,
    alertIfMissingBy: alertTime(settings.fullAt),
    walMaxLagMinutes: backupPolicy.walMaxLagMinutes,
    retention: settings.retention,
  };
}

export type RetentionKey = keyof BackupSettings["retention"];
export type SettingsErrors = Partial<Record<"fullAt" | RetentionKey, "time" | "tooFew" | "tooMany">>;

export function validateBackupSettings(s: BackupSettings): SettingsErrors {
  const errors: SettingsErrors = {};
  if (!(fullBackupTimes as readonly string[]).includes(s.fullAt)) errors.fullAt = "time";
  for (const key of Object.keys(retentionLimits) as RetentionKey[]) {
    const value = s.retention[key];
    const { min, max } = retentionLimits[key];
    if (!Number.isInteger(value) || value < min) errors[key] = "tooFew";
    else if (value > max) errors[key] = "tooMany";
  }
  return errors;
}

/** Saves a valid draft (owner only); `changed` is false when nothing differs. */
export function saveBackupSettings(
  role: Role,
  current: BackupSettings,
  draft: BackupSettings,
): { settings: BackupSettings; changed: boolean } {
  if (!canEditSettings(role)) throw new Error(`Role ${role} cannot change the backup policy`);
  if (Object.keys(validateBackupSettings(draft)).length > 0) throw new Error("Backup settings are not valid");
  const settings: BackupSettings = { fullAt: draft.fullAt, retention: { ...draft.retention } };
  const changed =
    current.fullAt !== settings.fullAt ||
    (Object.keys(settings.retention) as RetentionKey[]).some(
      (k) => current.retention[k] !== settings.retention[k],
    );
  return { settings, changed };
}

/**
 * «Проверить восстановление сейчас» (owner only): the last good full copy is
 * restored into a scratch database and row counts are compared (§9). The
 * prototype appends the result as a new `restore_test` record; the live
 * database is never touched. Returns a new array, the old one is unchanged.
 */
export function recordRestoreTest(
  role: Role,
  runs: readonly BackupRun[],
  now: string,
  id: string,
): BackupRun[] {
  if (!canEditSettings(role)) throw new Error(`Role ${role} cannot run a restore test`);
  if (!runs.some((r) => r.kind === "full" && r.status === "ok"))
    throw new Error("There is no successful full backup to test");
  const run: BackupRun = {
    id,
    kind: "restore_test",
    startedAt: now,
    finishedAt: now,
    status: "ok",
    location: "primary",
    checksumOk: true,
  };
  return [...runs, run];
}

/** Runs newest first, for the table of recent copies. */
export function recentRuns(runs: readonly BackupRun[], limit = 8): BackupRun[] {
  return [...runs]
    .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
    .slice(0, limit);
}

/** Seconds a run took, or null while it has no finish time. */
export function runSeconds(run: BackupRun): number | null {
  if (!run.finishedAt) return null;
  return Math.max(
    0,
    Math.round((new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) / 1000),
  );
}
