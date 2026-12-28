/**
 * Backups (B-36a, docs/BACKEND.md §9, docs/adr/0009-backups-local.md). PostgreSQL archives
 * every WAL file with WAL-G by itself (`archive_command` in docker-compose.yml); the worker adds
 * the nightly base backup, watches the archive and alerts the owner. It talks to WAL-G only
 * through `BackupDriver`, so the server (B-38a) can bring its own way of reaching the database
 * container without changing the jobs.
 */
import type { Readable } from "node:stream";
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
  /** WAL position where the backup ended (`finish_lsn`), when WAL-G lists it. */
  finishLsn?: number;
  /** The database cluster it was made of (a number too big for JavaScript, so a string). */
  systemId?: string;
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

/** A file of the local backup store, as the offsite copy sees it (B-36b). */
export interface LocalFile {
  /** Path relative to the store's root, e.g. `wal_005/000000010000000000000003.lz4`. */
  path: string;
  size: number;
  /** When it was last written. */
  modifiedAt?: Date;
}

/** Writes decrypted files from the offsite copy into a folder of the backup volume (B-36b). */
export interface RestoreSession {
  /** The public key (`age1…`) of the private key the session decrypts with. */
  readonly publicKey: string;
  /** Decrypts `ciphertext` into `<root>/<path>`; the file appears only once it is complete. */
  write(root: string, path: string, ciphertext: Readable, signal?: AbortSignal): Promise<void>;
  /** Removes the private key from the container. Always call it, also after a failure. */
  close(): Promise<void>;
}

/**
 * What the offsite copy needs from the machine that holds the backups (B-36b): the database's
 * identity, the backup files, age to encrypt them and, for a restore, to decrypt them. The PC
 * reaches all of it with `docker compose exec` (DockerComposeDriver); the server's driver comes
 * with B-38a.
 */
export interface OffsiteDriver {
  /** WAL-G's local store, e.g. `/backups/pg`. */
  readonly prefix: string;
  /** `Database system identifier` of the cluster (pg_controldata): new for every fresh database. */
  systemIdentifier(signal?: AbortSignal): Promise<string>;
  /** Every file under `root` (a folder of the backup volume); empty when it does not exist yet. */
  listFiles(root: string, signal?: AbortSignal): Promise<LocalFile[]>;
  /** `<prefix>/<path>` encrypted to `recipient`; the stream fails when age fails. */
  encrypt(path: string, recipient: string, signal?: AbortSignal): Readable;
  /** Puts the owner's private key (one `AGE-SECRET-KEY-1…` line) where age can read it, for a restore. */
  openRestore(identity: string, signal?: AbortSignal): Promise<RestoreSession>;
  /** `sha256sum` lines of one base backup under `root` (as `BackupDriver.manifest` for the live store). */
  manifestAt(root: string, name: string, signal?: AbortSignal): Promise<string[]>;
}

/** Deleting from the local store, for retention only (B-36b part 2b). */
export interface RetentionDriver {
  /**
   * Deletes files of the local store (paths relative to it, in the order given), then the
   * folders of `backups` once empty.
   */
  remove(paths: readonly string[], backups: readonly string[], signal?: AbortSignal): Promise<void>;
}

/** Decrypts age files with the owner's private key, for a restore of the file storage (B-36b part 3). */
export interface DecryptSession {
  /** The public key (`age1…`) of the private key the session decrypts with. */
  readonly publicKey: string;
  /** The plaintext of `ciphertext`; the stream fails when age fails (wrong key, damaged file). */
  decrypt(ciphertext: Readable, signal?: AbortSignal): Readable;
  /** Removes the private key from the container. Always call it, also after a failure. */
  close(): Promise<void>;
}

/**
 * age for bytes that are not on the backup volume: the files of the app's S3 storage (photos,
 * PDFs) are streamed through it on their way to and from the offsite bucket (B-36b part 3).
 */
export interface FilesCryptoDriver {
  /** `input` encrypted to `recipient`; the stream fails when age or `input` fails. */
  encryptStream(input: Readable, recipient: string, signal?: AbortSignal): Readable;
  /** Puts the owner's private key where age can read it, like `OffsiteDriver.openRestore`. */
  openDecrypt(identity: string, signal?: AbortSignal): Promise<DecryptSession>;
}

/**
 * What a database holds, as the restore test compares it (B-37a): row counts of every table of
 * the `public` schema, the newest journal entry, and the database's size. The same query runs
 * on the live database and on the restored copy (`SNAPSHOT_SQL` in restore-test.ts).
 */
export interface DatabaseSnapshot {
  tables: Record<string, number>;
  /** `audit_events.seq` of the newest journal entry, or null when the journal is empty. */
  auditSeq: number | null;
  /** Its `hash`: equal hashes at one `seq` mean the whole journal up to it is identical. */
  auditHash: string | null;
  bytes: number;
}

/**
 * Restores a base backup into a scratch PostgreSQL next to the live one (B-37a): fetches it from
 * a WAL-G store, replays the archived WAL to the end, starts it on its own port and socket, runs
 * `snapshotSql` there, then stops it and deletes the copy. The live database is not touched.
 */
export interface RestoreTestDriver {
  readonly target: string;
  /** The live store, e.g. `/backups/pg`. */
  readonly prefix: string;
  /** Base backups of a WAL-G store on the backup volume (the live one or a copy), oldest first. */
  listBaseAt(store: string, signal?: AbortSignal): Promise<BaseBackup[]>;
  /** The histories in a store and in the other folders of the backup volume. */
  timelinesAt(store: string, signal?: AbortSignal): Promise<StoreTimelines>;
  restoreSnapshot(
    store: string,
    backup: string,
    snapshotSql: string,
    signal?: AbortSignal,
    options?: RestoreSnapshotOptions,
  ): Promise<{ output: string; replayedWal: number }>;
}

/** One history of the database: every restore starts a new one (`timelines.ts`). */
export interface Timeline {
  id: number;
  /** The folder of the backup volume that holds it, e.g. `/backups/pg`. */
  folder: string;
  /** The database cluster it belongs to, or null when its first WAL files are not kept any more. */
  systemId: string | null;
  /** The timelines it came from, oldest first, each with the WAL position where it was left. */
  from: { timeline: number; until: bigint }[];
  /** Its first transaction, or null when its first WAL files are not kept any more. */
  began: Date | null;
}

export interface StoreTimelines {
  timelines: Timeline[];
  /** The highest number in any folder of the backup volume. */
  highest: number;
}

export interface RestoreSnapshotOptions {
  /** The timeline to replay (`restorePoint`); by default the one the backup was made on. */
  timeline?: number;
  /**
   * Free space the scratch folder's disk must have before anything is fetched; less refuses the
   * test, so the copy can never fill the disk the live database writes to.
   */
  minFreeBytes?: number;
}
