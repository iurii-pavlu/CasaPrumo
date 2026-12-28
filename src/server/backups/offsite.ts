/**
 * The encrypted offsite copy (B-36b, docs/BACKEND.md §9, docs/adr/0013-backups-offsite.md).
 *
 * Every file of WAL-G's local store (base backups and archived WAL) is encrypted with age to the
 * owner's public key inside the database container and streamed to an S3-compatible bucket at
 * another provider: `pg/<database system identifier>/<path>.age`. The copy only adds files: it
 * never overwrites or deletes offsite, so a wiped or new server can never wipe the offsite copy.
 * A file that is there with other content stays as it is and is reported, after everything else has
 * been copied: one such file must never stop the copy.
 * A base backup's sentinel goes last, so a backup whose sentinel is offsite is complete there.
 * A restore downloads and decrypts it all again with the owner's private key.
 */
import { Transform, type Readable } from "node:stream";
import { and, desc, eq, inArray } from "drizzle-orm";
import { backupRuns } from "@/db/schema";
import { recordAuditEvent, systemContext, type AuditContext } from "@/server/audit";
import { errorText } from "@/server/jobs/runner";
import { encryptedSize, plainSize } from "./age";
import { readOffsiteSettings, type OffsiteSettings } from "./config";
import { S3OffsiteStore, type OffsiteStore } from "./offsite-store";
import { sendAlert } from "./service";
import type { BackupDb, LocalFile, OffsiteDriver } from "./types";
import { BASE_BACKUP_FOLDER, isBackupFilePath, manifestChecksum, WAL_FOLDER, WALG_TEMP_FILE } from "./walg";

/** Folder of the database backups in the offsite bucket (the file storage is under `files/`). */
export const OFFSITE_PG = "pg";
/** Suffix of every encrypted object. */
export const AGE_SUFFIX = ".age";
/** Default folder of the backup volume a restore writes to; never WAL-G's live `pg` store. */
export const RESTORE_ROOT = "/backups/offsite-restore";

const SENTINEL = /^basebackups_005\/(base_[0-9A-F]{24}(?:_D_[0-9A-F]{24})?)_backup_stop_sentinel\.json$/;
const BASE_FILE = /^basebackups_005\/(base_[0-9A-F]{24}(?:_D_[0-9A-F]{24})?)\//;

const backupOf = (path: string): string | null =>
  BASE_FILE.exec(path)?.[1] ?? SENTINEL.exec(path)?.[1] ?? null;

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;

/** The object key of a local backup file. */
export function offsiteKey(systemId: string, path: string): string {
  return `${OFFSITE_PG}/${systemId}/${path}${AGE_SUFFIX}`;
}

/** Order that keeps the offsite copy usable at every moment: WAL, backup files, sentinels last. */
function rank(path: string): number {
  if (path.startsWith(`${WAL_FOLDER}/`)) return 0;
  return SENTINEL.test(path) ? 2 : 1;
}
const byRank = (a: { path: string }, b: { path: string }) =>
  rank(a.path) - rank(b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

export interface OffsitePlan {
  /** Files to upload now, in upload order. */
  upload: LocalFile[];
  /** Files already offsite with the right size. */
  present: number;
  /** Files offsite with other content than this file: never overwritten, an error. */
  conflicts: string[];
  /** Base backups still being made (no sentinel yet): their files wait for the next run. */
  waiting: string[];
  /** Base backups whose sentinel this upload sends, i.e. complete offsite once it succeeds. */
  completes: string[];
}

const HISTORY = /^wal_005\/[0-9A-F]{8}\.history\./;
/** The clocks of this machine and of the provider may differ by this much. */
const CLOCKS_MS = 60_000;

/**
 * What to upload: every finished file of the local store that is not offsite yet. Skips WAL-G's
 * temporary files and the files of a base backup still being made. Pure, unit-tested.
 *
 * The content offsite cannot be read here (only the owner's key opens it), so a file of the same size
 * counts as copied. Except a `.history` file, small and often of the same size in two different
 * histories: with `uploadedAt`, one written here after it was uploaded is another file.
 */
export function planOffsiteCopy(
  local: readonly LocalFile[],
  remote: ReadonlyMap<string, number>,
  systemId: string,
  uploadedAt: ReadonlyMap<string, Date> = new Map(),
): OffsitePlan {
  const files = local.filter((f) => isBackupFilePath(f.path) && !WALG_TEMP_FILE.test(f.path));
  const sentinels = new Set(files.map((f) => SENTINEL.exec(f.path)?.[1]).filter(Boolean));
  const waiting = new Set<string>();
  const plan: OffsitePlan = { upload: [], present: 0, conflicts: [], waiting: [], completes: [] };
  for (const file of files) {
    const backup = BASE_FILE.exec(file.path)?.[1];
    if (backup && !sentinels.has(backup)) {
      waiting.add(backup);
      continue;
    }
    const key = offsiteKey(systemId, file.path);
    const size = remote.get(key);
    const uploaded = HISTORY.test(file.path) ? uploadedAt.get(key) : undefined;
    const other = uploaded && file.modifiedAt && file.modifiedAt.getTime() > uploaded.getTime() + CLOCKS_MS;
    if (size === undefined) plan.upload.push(file);
    else if (size === encryptedSize(file.size) && !other) plan.present += 1;
    else plan.conflicts.push(file.path);
  }
  // A base backup with such a file would be complete offsite by its sentinel but not restore.
  const mixed = new Set(plan.conflicts.map((path) => backupOf(path)).filter((name) => name !== null));
  plan.upload = plan.upload.filter((f) => !mixed.has(backupOf(f.path)));
  plan.upload.sort(byRank);
  plan.waiting = [...waiting].sort();
  plan.completes = plan.upload.map((f) => SENTINEL.exec(f.path)?.[1]).filter((n): n is string => !!n);
  plan.conflicts.sort();
  return plan;
}

/** Passes `stream` on and fails it unless it carries exactly `length` bytes. */
export function exactly(stream: Readable, length: number, label: string): Readable {
  let seen = 0;
  const counted = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      if (seen > length) done(new Error(`${label}: age wrote more than the expected ${length} bytes`));
      else done(null, chunk);
    },
    flush(done) {
      done(seen === length ? null : new Error(`${label}: age wrote ${seen} bytes, expected ${length}`));
    },
  });
  stream.on("error", (error) => counted.destroy(error));
  counted.on("close", () => {
    if (!stream.destroyed) stream.destroy();
  });
  return stream.pipe(counted);
}

/**
 * Uploads `body` and fails cleanly when the stream fails on the way (age refused the key, a file
 * changed size): the request is aborted instead of waiting for bytes that never come, and the
 * stream's error is what the caller sees.
 */
export async function upload(
  store: OffsiteStore,
  key: string,
  body: Readable,
  length: number,
  signal?: AbortSignal,
  contentType?: string,
): Promise<void> {
  const abort = new AbortController();
  let failure: unknown = null;
  body.on("error", (error) => {
    failure ??= error;
    abort.abort(error);
  });
  try {
    await store.put(
      key,
      body,
      length,
      signal ? AbortSignal.any([signal, abort.signal]) : abort.signal,
      contentType,
    );
  } catch (error) {
    body.destroy();
    throw failure ?? error;
  }
  if (failure) throw failure;
}

/** Files offsite under the same names with other content; everything else was copied. */
class OffsiteClash extends Error {}

export interface OffsiteCopyOptions {
  driver: OffsiteDriver;
  /** Tests pass an in-memory bucket; by default the bucket of the BACKUP_S3_* variables. */
  store?: (settings: OffsiteSettings) => OffsiteStore;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  signal?: AbortSignal;
  context?: AuditContext;
}

export type OffsiteCopyResult =
  | { state: "off" }
  | {
      state: "ok";
      location: string;
      uploaded: number;
      bytes: number;
      present: number;
      /** Base backups that became complete offsite in this run. */
      completed: string[];
      /** Base backups still being made, copied by a later run. */
      waiting: string[];
    };

/**
 * One run of the offsite copy (the `backup_offsite` job every 5 minutes, `npm run backup --
 * offsite`). Off without the variables. Writes `backup_runs` (kind `offsite`) and the journal for
 * each base backup that became complete offsite and when the state changes (first run, failing,
 * working again); a failure alerts the owner once, not every 5 minutes. Throws on failure, after
 * recording it; for files that clash, after everything else has been copied.
 */
export async function runOffsiteCopy(db: BackupDb, options: OffsiteCopyOptions): Promise<OffsiteCopyResult> {
  const now = options.now ?? (() => new Date());
  const context = options.context ?? systemContext("job");
  const startedAt = now();
  let location = "offsite";
  try {
    const settings = readOffsiteSettings(options.env);
    if (!settings) return { state: "off" };
    const store = (options.store ?? ((s) => new S3OffsiteStore(s)))(settings);
    location = `offsite:${store.label}`;
    const { driver, signal } = options;
    const systemId = await driver.systemIdentifier(signal);
    location = `offsite:${store.label}/${OFFSITE_PG}/${systemId}`;
    const [local, remote] = await Promise.all([
      driver.listFiles(driver.prefix, signal),
      store.list(`${OFFSITE_PG}/${systemId}/`, signal),
    ]);
    // A restore leaves one or two of these files here: one small request each.
    const uploadedAt = new Map<string, Date>();
    for (const file of local.filter((f) => HISTORY.test(f.path))) {
      const key = offsiteKey(systemId, file.path);
      if (remote.has(key)) for (const [k, at] of await store.uploadedAt(key, signal)) uploadedAt.set(k, at);
    }
    const plan = planOffsiteCopy(local, remote, systemId, uploadedAt);
    let bytes = 0;
    for (const file of plan.upload) {
      const length = encryptedSize(file.size);
      const body = exactly(driver.encrypt(file.path, settings.recipient, signal), length, file.path);
      try {
        await upload(store, offsiteKey(systemId, file.path), body, length, signal);
      } catch (error) {
        throw new Error(`Upload of ${file.path} failed: ${errorText(error)}`);
      }
      bytes += length;
    }
    // Only now: what does not clash is safe offsite, and the owner is told about the rest.
    const clash =
      plan.conflicts.length === 0
        ? null
        : new OffsiteClash(
            `The offsite bucket already holds ${plan.conflicts.length} file(s) with other content, not overwritten: ${plan.conflicts.slice(0, 3).join(", ")}. Everything else was copied (${plan.upload.length} file(s) now). See docs/RUNBOOK_RESTORE.md, «already holds»`,
          );

    const finishedAt = now();
    const last = await lastOffsiteStatus(db);
    if (last !== "ok" && !clash) {
      await db.insert(backupRuns).values({
        kind: "offsite",
        startedAt,
        finishedAt,
        status: "ok",
        sizeBytes: bytes,
        location,
      });
      await recordAuditEvent(db, context, {
        section: "reports",
        action: "backup",
        entityType: "backup_runs",
        entityId: "offsite",
        summaryRu:
          last === "failed"
            ? `Копия бэкапов во внешнее хранилище снова работает (${store.label})`
            : `Копия бэкапов во внешнее хранилище работает: ${store.label}, всё шифруется ключом владельца`,
        diff: { after: { kind: "offsite", location, uploaded: plan.upload.length, bytes } },
      });
      if (last === "failed") await sendAlert(db, { kind: "offsite_recovered" });
    }
    for (const name of plan.completes) {
      const files = local.filter(
        (f) => f.path.startsWith(`${BASE_BACKUP_FOLDER}/${name}/`) || SENTINEL.exec(f.path)?.[1] === name,
      );
      const size = files.reduce((sum, f) => sum + encryptedSize(f.size), 0);
      const backupLocation = `${location}/${BASE_BACKUP_FOLDER}/${name}`;
      const [row] = await db
        .insert(backupRuns)
        .values({
          kind: "offsite",
          startedAt,
          finishedAt,
          status: "ok",
          sizeBytes: size,
          location: backupLocation,
        })
        .returning({ id: backupRuns.id });
      await recordAuditEvent(db, context, {
        section: "reports",
        action: "backup",
        entityType: "backup_runs",
        entityId: row.id,
        summaryRu: `Бэкап базы ${name} скопирован во внешнее хранилище (зашифрован), ${mb(size)}`,
        diff: {
          after: { kind: "offsite", name, sizeBytes: size, files: files.length, location: backupLocation },
        },
      });
    }
    if (clash) throw clash;
    return {
      state: "ok",
      location,
      uploaded: plan.upload.length,
      bytes,
      present: plan.present,
      completed: plan.completes,
      waiting: plan.waiting,
    };
  } catch (error) {
    const message = errorText(error);
    console.error(JSON.stringify({ level: "error", msg: "offsite backup copy failed", error: message }));
    if ((await lastOffsiteStatus(db)) !== "failed") {
      const finishedAt = now();
      await db
        .insert(backupRuns)
        .values({ kind: "offsite", startedAt, finishedAt, status: "failed", location, error: message });
      const alert = await sendAlert(db, {
        kind: error instanceof OffsiteClash ? "offsite_clash" : "offsite_failing",
        detail: message,
      });
      await recordAuditEvent(db, context, {
        section: "reports",
        action: "backup",
        entityType: "backup_runs",
        entityId: "offsite",
        summaryRu:
          error instanceof OffsiteClash
            ? `Копия бэкапов во внешнее хранилище: часть файлов не скопирована, остальные скопированы: ${message}`
            : `Копия бэкапов во внешнее хранилище не удалась: ${message}`,
        diff: { after: { kind: "offsite", location, error: message, alert } },
        result: "error",
        errorCode: "OFFSITE_COPY_FAILED",
      });
    }
    throw error;
  }
}

/** Status of the newest `offsite` row, or null before the first one. */
async function lastOffsiteStatus(db: BackupDb): Promise<"ok" | "failed" | "running" | null> {
  const [row] = await db
    .select({ status: backupRuns.status })
    .from(backupRuns)
    .where(eq(backupRuns.kind, "offsite"))
    .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
    .limit(1);
  return row?.status ?? null;
}

export interface OffsiteRestoreOptions {
  driver: OffsiteDriver;
  store: OffsiteStore;
  /** The owner's private key line (`AGE-SECRET-KEY-1…`), from their key file. */
  identity: string;
  /** Folder of the backup volume to write to; `RESTORE_ROOT` by default. */
  root?: string;
  /** Which database's backups, when the bucket holds more than one (`pg/<id>/`). */
  systemId?: string;
  signal?: AbortSignal;
  onFile?: (path: string, index: number, total: number) => void;
}

export interface OffsiteRestoreResult {
  systemId: string;
  root: string;
  /** The public key of the private key used. */
  publicKey: string;
  /** Files decrypted now. */
  restored: number;
  /** Files already in the folder with the right size (a second run continues where one stopped). */
  skipped: number;
  /** Plaintext bytes written now. */
  bytes: number;
  /** Complete base backups in the folder (their sentinel is there). */
  backups: string[];
}

/** The database system identifiers that have backups in the bucket. */
export async function offsiteSystems(store: OffsiteStore, signal?: AbortSignal): Promise<string[]> {
  return (await store.folders(`${OFFSITE_PG}/`, signal))
    .map((folder) => folder.slice(OFFSITE_PG.length + 1, -1))
    .filter((id) => /^\d{1,20}$/.test(id));
}

/**
 * Downloads and decrypts the whole offsite copy of one database into a folder of the backup
 * volume, in WAL-G's own layout, so WAL-G can restore from it (B-37). Files already there with the
 * right size are skipped, so a run that stopped can be repeated. Never writes into WAL-G's live
 * store, and never changes anything offsite.
 */
export async function restoreFromOffsite(options: OffsiteRestoreOptions): Promise<OffsiteRestoreResult> {
  const { driver, store, signal } = options;
  const root = options.root ?? RESTORE_ROOT;
  if (root === driver.prefix) throw new Error("A restore never writes into the live backup store");
  const systems = await offsiteSystems(store, signal);
  let systemId = options.systemId;
  if (systemId === undefined) {
    if (systems.length === 0) throw new Error("The offsite bucket holds no database backups");
    if (systems.length > 1)
      throw new Error(
        `The bucket holds backups of ${systems.length} databases (${systems.join(", ")}): pick one`,
      );
    systemId = systems[0];
  } else if (!systems.includes(systemId)) throw new Error(`No backups of database ${systemId} in the bucket`);

  const prefix = `${OFFSITE_PG}/${systemId}/`;
  const remote: { key: string; path: string; size: number }[] = [];
  for (const [key, encrypted] of await store.list(prefix, signal)) {
    const path = key.slice(prefix.length, -AGE_SUFFIX.length);
    const size = key.endsWith(AGE_SUFFIX) ? plainSize(encrypted) : null;
    if (size === null || !isBackupFilePath(path))
      throw new Error(`Unexpected object in the offsite bucket, refusing to restore: ${key}`);
    remote.push({ key, path, size });
  }
  remote.sort(byRank);

  const session = await driver.openRestore(options.identity, signal);
  try {
    const existing = new Map((await driver.listFiles(root, signal)).map((f) => [f.path, f.size]));
    // A folder that already holds backup files this copy does not have (another database, or an
    // older restore) would mix two backups that WAL-G cannot tell apart: refuse, never delete.
    const expected = new Set(remote.map((f) => f.path));
    const foreign = [...existing.keys()].filter(
      (path) => isBackupFilePath(path) && !path.endsWith(".part") && !expected.has(path),
    );
    if (foreign.length > 0)
      throw new Error(
        `${root} already holds ${foreign.length} backup file(s) that are not in this offsite copy (e.g. ${foreign.sort()[0]}): restore into an empty folder with --to <new folder>`,
      );
    let restored = 0;
    let skipped = 0;
    let bytes = 0;
    for (const [index, file] of remote.entries()) {
      options.onFile?.(file.path, index + 1, remote.length);
      if (existing.get(file.path) === file.size) {
        skipped += 1;
        continue;
      }
      try {
        await session.write(root, file.path, await store.get(file.key, signal), signal);
      } catch (error) {
        if (/no identity matched/.test(errorText(error)))
          throw new Error(
            "This key file does not open the offsite backups: they were encrypted to another age key (BACKUP_AGE_RECIPIENT at the time)",
          );
        throw error;
      }
      restored += 1;
      bytes += file.size;
    }
    const written = new Map((await driver.listFiles(root, signal)).map((f) => [f.path, f.size]));
    const wrong = remote.filter((f) => written.get(f.path) !== f.size);
    if (wrong.length > 0)
      throw new Error(`${wrong.length} restored file(s) have the wrong size: ${wrong[0].path}`);
    const backups = remote.map((f) => SENTINEL.exec(f.path)?.[1]).filter((n): n is string => !!n);
    return { systemId, root, publicKey: session.publicKey, restored, skipped, bytes, backups };
  } finally {
    await session.close();
  }
}

export interface RestoredCheck {
  name: string;
  checksum: string;
  /** The checksum `backup_runs` recorded when the backup was made, or null (e.g. a new server). */
  recorded: string | null;
}

/**
 * Recomputes each restored base backup's checksum (as B-36a did right after making it) and finds
 * the value recorded then, so a restore proves it got back the very same files.
 */
export async function checkRestoredBackups(
  db: BackupDb,
  driver: OffsiteDriver,
  root: string,
  names: readonly string[],
  signal?: AbortSignal,
): Promise<RestoredCheck[]> {
  const locations = names.map((name) => `local:pg/${BASE_BACKUP_FOLDER}/${name}`);
  const rows =
    locations.length === 0
      ? []
      : await db
          .select({ location: backupRuns.location, checksum: backupRuns.checksum })
          .from(backupRuns)
          .where(
            and(
              eq(backupRuns.kind, "full"),
              eq(backupRuns.status, "ok"),
              inArray(backupRuns.location, locations),
            ),
          );
  const results: RestoredCheck[] = [];
  for (const name of names) {
    const checksum = manifestChecksum(
      await driver.manifestAt(root, name, signal),
      `${root}/${BASE_BACKUP_FOLDER}`,
    );
    const recorded =
      rows.find((r) => r.location === `local:pg/${BASE_BACKUP_FOLDER}/${name}` && r.checksum)?.checksum ??
      null;
    results.push({ name, checksum, recorded });
  }
  return results;
}
