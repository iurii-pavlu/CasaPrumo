import {
  checkBackupOverdue,
  checkWalArchiving,
  DockerComposeDriver,
  runBaseBackup,
  type BackupDriver,
  type ClientProvider,
} from "@/server/backups";
import { resolveTelegramClient } from "@/server/telegram";
import { JOB_DEFAULTS, type JobDefinition } from "./types";

/** The B-30 client: the bot token from Settings or `.env`, else the stand-in that only logs. */
export const telegramClient: ClientProvider = async (db) => (await resolveTelegramClient(db)).client;

export interface BackupJobDeps {
  driver?: BackupDriver;
  client?: ClientProvider;
}

/** BACKEND §5 `backup_nightly`: base backup at 03:00 São Paulo time (B-36a). */
export function backupNightlyJob(deps: BackupJobDeps = {}): JobDefinition {
  const retryLimit = JOB_DEFAULTS.retryLimit;
  return {
    name: "backup_nightly",
    description:
      "Base backup of PostgreSQL with WAL-G every night; alerts the owner on the last failed attempt",
    schedule: "0 3 * * *",
    retryLimit,
    // A base backup copies the whole database; give it time as the data grows.
    timeoutSeconds: 2 * 3600,
    async run({ db, attempt, signal }) {
      await runBaseBackup(db, {
        driver: deps.driver ?? new DockerComposeDriver(),
        source: "schedule",
        attempt,
        alertOnFailure: attempt > retryLimit,
        client: deps.client ?? telegramClient,
        signal,
      });
    },
  };
}

/** Watches continuous WAL archiving every 5 minutes; alerts when it stops and when it works again. */
export function backupWalCheckJob(deps: BackupJobDeps = {}): JobDefinition {
  return {
    name: "backup_wal_check",
    description: "Checks every 5 minutes that WAL files reach the backup; alerts the owner on a change",
    schedule: "*/5 * * * *",
    // The next check comes in 5 minutes anyway.
    retryLimit: 0,
    timeoutSeconds: 120,
    async run({ db }) {
      await checkWalArchiving(db, { client: deps.client ?? telegramClient });
    },
  };
}

/** BACKEND §9: no successful backup by 04:00 → Telegram to the owner. */
export function backupOverdueCheckJob(deps: BackupJobDeps = {}): JobDefinition {
  return {
    name: "backup_overdue_check",
    description: "At 04:00 checks that today's base backup succeeded; alerts the owner if not",
    schedule: "0 4 * * *",
    async run({ db }) {
      await checkBackupOverdue(db, { client: deps.client ?? telegramClient });
    },
  };
}

export const backupNightly = backupNightlyJob();
export const backupWalCheck = backupWalCheckJob();
export const backupOverdueCheck = backupOverdueCheckJob();
