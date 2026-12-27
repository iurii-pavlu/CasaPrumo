import {
  checkBackupOverdue,
  checkWalArchiving,
  localBackupDriver,
  runBaseBackup,
  runBackupRetention,
  runBackupVerify,
  runRestoreTest,
  isFirstSunday,
  localDay,
  runFilesCopy,
  runOffsiteCopy,
  type BackupDriver,
  type FilesCryptoDriver,
  type OffsiteDriver,
  type OffsiteStore,
  type OffsiteSettings,
  type RestoreTestDriver,
  type RetentionDriver,
} from "@/server/backups";
import type { S3Settings } from "@/server/files/storage";
import { JOB_DEFAULTS, JOBS_TIME_ZONE, type JobDefinition } from "./types";

export interface BackupJobDeps {
  driver?: BackupDriver & OffsiteDriver;
  /** For `backup_retention`, which also deletes; tests pass a fake. */
  retentionDriver?: BackupDriver & OffsiteDriver & RetentionDriver;
  /** For `backup_files`: age for the storage's objects; tests pass a fake. */
  filesDriver?: FilesCryptoDriver;
  /** For `restore_test`: restores into a scratch database; tests pass a fake. */
  restoreDriver?: RestoreTestDriver;
  store?: (settings: OffsiteSettings) => OffsiteStore;
  /** For `backup_files`: the app's storage bucket; tests pass one in memory. */
  source?: (settings: S3Settings) => OffsiteStore;
  env?: Record<string, string | undefined>;
}

/** BACKEND §5 `backup_nightly`: base backup at 03:00 São Paulo time (B-36a). */
export function backupNightlyJob(deps: BackupJobDeps = {}): JobDefinition {
  const retryLimit = JOB_DEFAULTS.retryLimit;
  return {
    name: "backup_nightly",
    // It tells the owner itself on its last failed attempt (S6: no second message).
    ownFailureAlert: true,
    // `backup_overdue_check` tells the owner at 04:00 when no backup went well today.
    ownMissedAlert: true,
    description:
      "Base backup of PostgreSQL with WAL-G every night; alerts the owner on the last failed attempt",
    schedule: "0 3 * * *",
    retryLimit,
    // A base backup copies the whole database; give it time as the data grows.
    timeoutSeconds: 2 * 3600,
    async run({ db, attempt, signal }) {
      await runBaseBackup(db, {
        driver: deps.driver ?? localBackupDriver(),
        source: "schedule",
        attempt,
        alertOnFailure: attempt > retryLimit,
        signal,
      });
    },
  };
}

/** Watches continuous WAL archiving every 5 minutes; alerts when it stops and when it works again. */
export function backupWalCheckJob(): JobDefinition {
  return {
    name: "backup_wal_check",
    description: "Checks every 5 minutes that WAL files reach the backup; alerts the owner on a change",
    schedule: "*/5 * * * *",
    // The next check comes in 5 minutes anyway.
    retryLimit: 0,
    timeoutSeconds: 120,
    async run({ db }) {
      await checkWalArchiving(db, {});
    },
  };
}

/** BACKEND §9: no successful backup by 04:00 → Telegram to the owner. */
export function backupOverdueCheckJob(): JobDefinition {
  return {
    name: "backup_overdue_check",
    description: "At 04:00 checks that today's base backup succeeded; alerts the owner if not",
    schedule: "0 4 * * *",
    async run({ db }) {
      await checkBackupOverdue(db, {});
    },
  };
}

/** Said once per worker start, not every 5 minutes, while the offsite copy is not set up. */
let offWarned = false;

/**
 * BACKEND §9 offsite copy (B-36b): every 5 minutes, the new base backup and WAL files, encrypted
 * with age, to the bucket of the BACKUP_S3_* variables. Off (one warning in the log) until they
 * are set; a failure alerts the owner once and again when it works.
 */
export function backupOffsiteJob(deps: BackupJobDeps = {}): JobDefinition {
  return {
    name: "backup_offsite",
    // It tells the owner itself on its last failed attempt (S6: no second message).
    ownFailureAlert: true,
    description:
      "Copies new backup files, encrypted with the owner's age key, to the offsite bucket every 5 minutes",
    schedule: "*/5 * * * *",
    // The next run comes in 5 minutes and continues where this one stopped.
    retryLimit: 0,
    // The first copy of a large backup can take long; runs of one queue never overlap in the worker.
    timeoutSeconds: 3 * 3600,
    async run({ db, signal }) {
      const result = await runOffsiteCopy(db, {
        driver: deps.driver ?? localBackupDriver(),
        store: deps.store,
        env: deps.env,
        signal,
      });
      if (result.state === "off") {
        if (!offWarned)
          console.warn(
            JSON.stringify({
              level: "warn",
              msg: "offsite backup copy is OFF: backups exist only on this machine. Set BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY and BACKUP_AGE_RECIPIENT to turn it on",
            }),
          );
        offWarned = true;
      } else if (result.uploaded > 0)
        console.log(
          JSON.stringify({
            level: "info",
            msg: "offsite backup copy",
            uploaded: result.uploaded,
            bytes: result.bytes,
            completed: result.completed,
            location: result.location,
          }),
        );
    },
  };
}

/**
 * BACKEND §5 `backup_verify` at 03:40 (B-36b part 2): checks the newest base backup (fresh,
 * checksum, size, offsite copy complete); a failed check alerts the owner.
 */
export function backupVerifyJob(deps: BackupJobDeps = {}): JobDefinition {
  return {
    name: "backup_verify",
    // It tells the owner itself on its last failed attempt (S6: no second message).
    ownFailureAlert: true,
    description:
      "At 03:40 checks the newest base backup: recent, unchanged files, plausible size, complete offsite copy",
    schedule: "40 3 * * *",
    // A failed check, or one that could not run, is recorded and alerted once; tomorrow's run checks again.
    retryLimit: 0,
    timeoutSeconds: 3600,
    async run({ db, signal }) {
      await runBackupVerify(db, {
        driver: deps.driver ?? localBackupDriver(),
        store: deps.store,
        env: deps.env,
        signal,
      });
    },
  };
}

/**
 * BACKEND §9 retention 7 daily / 4 weekly / 12 monthly (B-36b part 2b) at 03:52, after
 * `backup_verify` (03:40) and between two runs of the 5-minute offsite copy: deletes old base
 * backups and WAL locally, then offsite, only after today's check passed.
 */
export function backupRetentionJob(deps: BackupJobDeps = {}): JobDefinition {
  return {
    name: "backup_retention",
    // It tells the owner itself on its last failed attempt (S6: no second message).
    ownFailureAlert: true,
    description:
      "At 03:52, after a passed daily check, deletes base backups and WAL beyond 7 daily, 4 weekly and 12 monthly, here and offsite",
    schedule: "52 3 * * *",
    // A failure is alerted once; the next day's run deletes what is left.
    retryLimit: 0,
    timeoutSeconds: 3600,
    async run({ db, signal }) {
      await runBackupRetention(db, {
        driver: deps.retentionDriver ?? localBackupDriver(),
        store: deps.store,
        env: deps.env,
        signal,
      });
    },
  };
}

/** Said once per worker start while the file copy has nothing to do. */
let filesOffWarned = false;

/**
 * BACKEND §9 "Files … nightly copy to a second bucket" (B-36b part 3) at 03:20: every object of
 * the app's storage (photos, PDFs) not yet offsite, encrypted with the owner's age key, to the
 * offsite bucket. Off until the BACKUP_* variables are set; every failure alerts the owner.
 */
export function backupFilesJob(deps: BackupJobDeps = {}): JobDefinition {
  return {
    name: "backup_files",
    // It tells the owner itself on its last failed attempt (S6: no second message).
    ownFailureAlert: true,
    description:
      "At 03:20 copies new files of the storage (photos, PDFs), encrypted with the owner's age key, to the offsite bucket",
    schedule: "20 3 * * *",
    // A failure is alerted; the next night's run copies everything still missing.
    retryLimit: 0,
    // The first copy sends every file there is.
    timeoutSeconds: 3 * 3600,
    async run({ db, signal }) {
      const result = await runFilesCopy(db, {
        driver: deps.filesDriver ?? localBackupDriver(),
        store: deps.store,
        source: deps.source,
        env: deps.env,
        signal,
      });
      if (result.state === "off") {
        if (!filesOffWarned)
          console.warn(
            JSON.stringify({
              level: "warn",
              msg:
                result.reason === "offsite"
                  ? "file storage offsite copy is OFF: photos and PDFs exist only on this machine. Set the BACKUP_S3_* variables and BACKUP_AGE_RECIPIENT to turn it on"
                  : "file storage offsite copy has nothing to copy: the S3_* file storage is not set up",
            }),
          );
        filesOffWarned = true;
      } else
        console.log(
          JSON.stringify({
            level: "info",
            msg: "file storage offsite copy",
            uploaded: result.uploaded,
            bytes: result.bytes,
            present: result.present,
            location: result.location,
          }),
        );
    },
  };
}

/**
 * BACKEND §5 `restore_test`, 1st Sunday 04:00 (B-37a): restores the newest base backup into a
 * scratch database next to the live one and compares them; a failure alerts the owner. Scheduled
 * every Sunday at 04:00 (cron cannot say "first Sunday"), it runs only on the month's first.
 */
export function restoreTestJob(deps: BackupJobDeps & { now?: () => Date } = {}): JobDefinition {
  return {
    name: "restore_test",
    // It tells the owner itself on its last failed attempt (S6: no second message).
    ownFailureAlert: true,
    description:
      "First Sunday of the month at 04:00: restores the newest backup into a scratch database and compares it",
    schedule: "0 4 * * 0",
    // A failure is alerted and journalled; next month's run tries again, or run it by hand.
    retryLimit: 0,
    timeoutSeconds: 2 * 60 * 60,
    async run({ db, signal }) {
      const now = deps.now ?? (() => new Date());
      if (!isFirstSunday(localDay(now(), JOBS_TIME_ZONE))) return;
      await runRestoreTest(db, {
        driver: deps.restoreDriver ?? localBackupDriver(),
        signal,
      });
    },
  };
}

export const backupNightly = backupNightlyJob();
export const backupWalCheck = backupWalCheckJob();
export const backupOverdueCheck = backupOverdueCheckJob();
export const backupOffsite = backupOffsiteJob();
export const backupVerify = backupVerifyJob();
export const backupRetention = backupRetentionJob();
export const backupFiles = backupFilesJob();
export const restoreTest = restoreTestJob();
