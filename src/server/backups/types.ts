/**
 * Backups (B-36a, docs/BACKEND.md §9, docs/adr/0009-backups-local.md). PostgreSQL archives
 * every WAL file with WAL-G by itself (`archive_command` in docker-compose.yml); the worker adds
 * the nightly base backup, watches the archive and alerts the owner. It talks to WAL-G only
 * through `BackupDriver`, so the server (B-38a) can bring its own way of reaching the database
 * container without changing the jobs.
 */
import type { DbExecutor } from "@/server/audit";

export type BackupDb = DbExecutor;

/** One base backup as WAL-G lists it. */
export interface BaseBackup {
  /** e.g. `base_000000010000000000000003`. */
  name: string;
  startTime: Date;
  finishTime: Date;
  /** Bytes on the backup disk (compressed). */
  compressedSize: number;
  /** Bytes of the database files it covers. */
  uncompressedSize: number;
  /** What we attached with `--add-user-data` (see `BackupUserData`), or null. */
  userData: BackupUserData | null;
}

/** Attached to every base backup we make, to find it again (idempotent retries). */
export interface BackupUserData {
  /** São Paulo calendar day the backup belongs to, `YYYY-MM-DD`. */
  day: string;
  /** `backup_runs.id` of the run that made it. */
  runId: string;
  /** `schedule` (the 03:00 job) or `manual` (`npm run backup`). */
  source: "schedule" | "manual";
}

export interface BackupDriver {
  /** Shown in logs and `backup_runs.location`, e.g. `local`. */
  readonly target: string;
  /** Folder of the base backups as `manifest` prints paths, e.g. `/backups/pg/basebackups_005`. */
  readonly baseBackupRoot: string;
  /** Makes a base backup of the running database. */
  pushBase(userData: BackupUserData, signal?: AbortSignal): Promise<void>;
  /** Every base backup on the target, oldest first. */
  listBase(signal?: AbortSignal): Promise<BaseBackup[]>;
  /** `sha256sum` lines (`<hex>  <path>`) of every file of one base backup. */
  manifest(name: string, signal?: AbortSignal): Promise<string[]>;
}

/** What `pg_stat_archiver` and the archive status folder say about WAL archiving. */
export interface ArchiverStatus {
  /** `archive_mode` setting: `on` when WAL is archived. */
  archiveMode: string;
  archivedCount: number;
  lastArchivedWal: string | null;
  lastArchivedAt: Date | null;
  failedCount: number;
  lastFailedWal: string | null;
  lastFailedAt: Date | null;
  /** WAL files waiting to be archived, or null when the worker's login may not look (needs pg_monitor). */
  waitingCount: number | null;
  /** When the oldest waiting file was finished, or null. */
  oldestWaitingAt: Date | null;
}
