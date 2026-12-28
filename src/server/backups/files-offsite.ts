/**
 * The encrypted offsite copy of the file storage (B-36b part 3, docs/BACKEND.md §9 "Files",
 * docs/adr/0013-backups-offsite.md part 3): photos, quote PDFs and every other object of the
 * app's S3 bucket (S3_* variables, docs/adr/0004-object-storage.md).
 *
 * Every night each object that is not offsite yet is read from the storage, encrypted with age to
 * the owner's public key inside the database container (the same age and key as the database
 * backups) and streamed to the offsite bucket as `files/<storage bucket>/<key>.age`. Like the
 * database copy it only adds: it never overwrites or deletes offsite, so a deleted or damaged file
 * on the server stays safe there. A restore decrypts the objects back into a storage bucket, only
 * where the key is missing, and never overwrites a file that is there.
 *
 * The one exception is a client erased at their request (LGPD, C-30b): the files of their visits and
 * quotes are not copied, a copy that is still there is deleted, and a restore leaves them out. Their
 * closed archive (C-30c, `archive/<client id>/`) is copied like any file, by `archiveCopier` within
 * minutes, and only then do the copies of the visits go; on its day its copy is deleted too.
 */
import type { Readable } from "node:stream";
import { and, desc, eq } from "drizzle-orm";
import { backupRuns } from "@/db/schema";
import { recordAuditEvent, systemContext, type AuditContext } from "@/server/audit";
import { s3SettingsFromEnv, type S3Settings } from "@/server/files/storage";
import { errorText } from "@/server/jobs/runner";
import { encryptedSize, plainSize } from "./age";
import { readOffsiteSettings, type OffsiteSettings } from "./config";
import { ARCHIVE, archiveFolder, erasedFolders, inFolders, isPracticeCopy, thisPanel } from "./erasure-list";
import { AGE_SUFFIX, exactly, upload } from "./offsite";
import { S3OffsiteStore, type OffsiteStore } from "./offsite-store";
import { sendAlert } from "./service";
import type { BackupDb, FilesCryptoDriver } from "./types";

/** Folder of the file storage in the offsite bucket. */
export const OFFSITE_FILES = "files";

/** An S3 bucket name as the storage and the offsite layout accept it. */
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;

/** The offsite object key of `key` in the storage bucket `bucket`. */
export function filesOffsiteKey(bucket: string, key: string): string {
  return `${OFFSITE_FILES}/${bucket}/${key}${AGE_SUFFIX}`;
}

/** Content type of a restored file, from its name (the app serves files with the type in `files.mime`). */
export function contentTypeOf(key: string): string {
  const extension = /\.([a-z0-9]+)$/i.exec(key)?.[1]?.toLowerCase();
  switch (extension) {
    case "webp":
      return "image/webp";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "heic":
      return "image/heic";
    case "pdf":
      return "application/pdf";
    case "csv":
      return "text/csv";
    case "txt":
      return "text/plain";
    default:
      return "application/octet-stream";
  }
}

export interface FilesCopyPlan {
  /** Storage objects to copy now (key and plaintext size), in key order. */
  upload: { key: string; size: number }[];
  /** Objects already offsite with the right size. */
  present: number;
  /** Objects offsite with another size than this file encrypted: never overwritten, an error (but see `archive/`). */
  conflicts: string[];
}

/**
 * What to copy: every object of the storage that is not offsite yet. A "folder" marker (a key
 * ending in `/`) holds no file and is skipped. Pure, unit-tested.
 */
export function planFilesCopy(
  source: ReadonlyMap<string, number>,
  remote: ReadonlyMap<string, number>,
  bucket: string,
): FilesCopyPlan {
  const plan: FilesCopyPlan = { upload: [], present: 0, conflicts: [] };
  for (const [key, size] of [...source].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (key.endsWith("/")) continue;
    const offsite = remote.get(filesOffsiteKey(bucket, key));
    if (offsite === undefined) plan.upload.push({ key, size });
    else if (offsite === encryptedSize(size)) plan.present += 1;
    // The record of an archive is written again when an erasure that failed at its very end is repeated.
    else if (key.startsWith(`${ARCHIVE}/`)) plan.upload.push({ key, size });
    else plan.conflicts.push(key);
  }
  return plan;
}

/** The app's storage bucket (S3_* variables) as a store that can be listed, read and written. */
export function storageBucket(settings: S3Settings, bucket = settings.bucket): OffsiteStore {
  const url = new URL(settings.endpoint);
  return new S3OffsiteStore({
    endpoint: url.origin,
    region: settings.region,
    bucket,
    accessKeyId: settings.accessKeyId,
    secretAccessKey: settings.secretAccessKey,
    recipient: "",
    host: url.host,
  });
}

/** Encrypts one file of the storage and sends it to the offsite bucket; answers the bytes sent. */
async function sendFile(
  { driver, store, recipient }: { driver: FilesCryptoDriver; store: OffsiteStore; recipient: string },
  bucket: string,
  file: { key: string; size: number },
  plain: Readable,
  signal?: AbortSignal,
): Promise<number> {
  const length = encryptedSize(file.size);
  // The size from the listing is checked on the way: a file changed since it was listed fails
  // here instead of leaving a copy that does not match.
  const body = exactly(driver.encryptStream(plain, recipient, signal), length, file.key);
  try {
    await upload(store, filesOffsiteKey(bucket, file.key), body, length, signal);
  } catch (error) {
    throw new Error(`Upload of ${file.key} failed: ${errorText(error)}`);
  }
  return length;
}

/** Copies the closed archive of one erased client offsite; true once all of it is there. */
export type ArchiveCopier = (clientId: string, signal?: AbortSignal) => Promise<boolean>;

/**
 * The copier of closed archives (LGPD, C-30c), or null while the offsite copy or the storage is off. It
 * does not wait for the night: until the archive is offsite, a lost server would lose the messages.
 */
export function archiveCopier(
  options: Pick<FilesCopyOptions, "driver" | "store" | "source" | "env">,
): ArchiveCopier | null {
  // Also asked during a restore, where the public key may be missing: then nothing can be sent.
  const settings = readOffsiteSettings(options.env, { forRestore: true });
  const storage = s3SettingsFromEnv(options.env ?? process.env);
  if (!settings?.recipient || !storage || !BUCKET_NAME.test(storage.bucket)) return null;
  const store = (options.store ?? ((s) => new S3OffsiteStore(s)))(settings);
  const source = (options.source ?? ((s) => storageBucket(s)))(storage);
  return async (clientId, signal) => {
    const folder = archiveFolder(clientId);
    const objects = await source.list(folder, signal);
    // Not in this storage: a new server whose files are not restored yet.
    if (objects.size === 0) return false;
    const remote = await store.list(`${OFFSITE_FILES}/${storage.bucket}/${folder}`, signal);
    for (const file of planFilesCopy(objects, remote, storage.bucket).upload)
      await sendFile(
        { driver: options.driver, store, recipient: settings.recipient },
        storage.bucket,
        file,
        await source.get(file.key, signal),
        signal,
      );
    return true;
  };
}

export interface FilesCopyOptions {
  driver: FilesCryptoDriver;
  /** Tests pass in-memory buckets; by default the bucket of the BACKUP_S3_* variables… */
  store?: (settings: OffsiteSettings) => OffsiteStore;
  /** …and the storage of the S3_* variables. */
  source?: (settings: S3Settings) => OffsiteStore;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  signal?: AbortSignal;
  context?: AuditContext;
}

export type FilesCopyResult =
  /** Nothing to do: the offsite copy is off (`offsite`), or there is no file storage (`storage`). */
  | { state: "off"; reason: "offsite" | "storage" }
  | {
      state: "ok";
      runId: string;
      location: string;
      uploaded: number;
      /** Encrypted bytes sent now. */
      bytes: number;
      present: number;
      /** Copies of erased clients' files deleted now (LGPD). */
      erased: number;
    };

/** When the newest successful file copy finished, or null. */
async function lastOkFilesCopy(db: BackupDb): Promise<Date | null> {
  const [row] = await db
    .select({ at: backupRuns.finishedAt })
    .from(backupRuns)
    .where(and(eq(backupRuns.kind, "files"), eq(backupRuns.status, "ok")))
    .orderBy(desc(backupRuns.finishedAt))
    .limit(1);
  return row?.at ?? null;
}

/**
 * One run of the file copy (the `backup_files` job every night, `npm run backup -- files`). Off
 * without the offsite variables or without file storage. One `backup_runs` row (kind `files`)
 * per run, a journal entry when files were copied or the copy failed; a failure alerts the owners.
 * Throws on failure, after recording it.
 */
export async function runFilesCopy(db: BackupDb, options: FilesCopyOptions): Promise<FilesCopyResult> {
  const now = options.now ?? (() => new Date());
  const context = options.context ?? systemContext("job");
  const { driver, signal } = options;
  const startedAt = now();
  let location = "offsite";
  let runId: string | null = null;
  try {
    const settings = readOffsiteSettings(options.env);
    if (!settings) return { state: "off", reason: "offsite" };
    const storage = s3SettingsFromEnv(options.env ?? process.env);
    if (!storage) return { state: "off", reason: "storage" };
    if (!BUCKET_NAME.test(storage.bucket))
      throw new Error(`S3_BUCKET is not a bucket name: ${storage.bucket}`);
    const store = (options.store ?? ((s) => new S3OffsiteStore(s)))(settings);
    const source = (options.source ?? ((s) => storageBucket(s)))(storage);
    location = `offsite:${store.label}/${OFFSITE_FILES}/${storage.bucket}`;
    const [run] = await db
      .insert(backupRuns)
      .values({ kind: "files", startedAt, location })
      .returning({ id: backupRuns.id });
    runId = run.id;

    const prefix = `${OFFSITE_FILES}/${storage.bucket}/`;
    const [objects, remote] = await Promise.all([source.list("", signal), store.list(prefix, signal)]);
    // Erased clients (LGPD): nothing of theirs is copied, and what is still there goes. But a copy of
    // the database on a PC, where somebody practised, never deletes the server's copies.
    const here = await thisPanel(db, options.env);
    const sweeps = !(await isPracticeCopy(store, here, signal));
    const erased = await erasedFolders(db);
    for (const key of [...objects.keys()])
      if (inFolders(key, erased.never) || (!sweeps && key.startsWith(`${ARCHIVE}/`))) objects.delete(key);
    const gone = [...remote.keys()].filter(
      (key) => sweeps && inFolders(key.slice(prefix.length), erased.sweep),
    );
    await store.delete(gone, signal);
    const plan = planFilesCopy(objects, remote, storage.bucket);
    if (plan.conflicts.length > 0)
      throw new Error(
        `The offsite bucket already holds ${plan.conflicts.length} file(s) of another size, not overwritten: ${plan.conflicts.slice(0, 3).join(", ")}`,
      );
    let bytes = 0;
    const sent: string[] = [];
    for (const file of plan.upload) {
      let plain: Readable;
      try {
        plain = await source.get(file.key, signal);
      } catch (error) {
        // The client was erased since the listing: the file is gone, as it should be.
        if (inFolders(file.key, (await erasedFolders(db)).never)) continue;
        throw error;
      }
      bytes += await sendFile(
        { driver, store, recipient: settings.recipient },
        storage.bucket,
        file,
        plain,
        signal,
      );
      sent.push(file.key);
    }
    // A client erased while this ran: their copies may have been sent after the erasure looked here.
    // Those of an archive that is not offsite yet stay for `eraseOffsiteCopies`.
    const since = (await erasedFolders(db)).sweep;
    const late = sent.filter((key) => inFolders(key, since));
    await store.delete(
      late.map((key) => filesOffsiteKey(storage.bucket, key)),
      signal,
    );
    const uploaded = sent.length - late.length;
    const erasedNow = gone.length + late.length;

    await db
      .update(backupRuns)
      .set({ status: "ok", finishedAt: now(), sizeBytes: bytes })
      .where(eq(backupRuns.id, run.id));
    if (uploaded > 0 || erasedNow > 0)
      await recordAuditEvent(db, context, {
        section: "reports",
        action: "backup",
        entityType: "backup_runs",
        entityId: run.id,
        summaryRu: `Файлы (фото, PDF) скопированы во внешнее хранилище (зашифрованы): ${uploaded} новых, ${mb(bytes)}; всего там ${uploaded + plan.present}${erasedNow > 0 ? `; удалено копий файлов удалённых клиентов (LGPD): ${erasedNow}` : ""}`,
        diff: {
          after: { kind: "files", location, uploaded, bytes, present: plan.present, erased: erasedNow },
        },
      });
    return {
      state: "ok",
      runId: run.id,
      location,
      uploaded,
      bytes,
      present: plan.present,
      erased: erasedNow,
    };
  } catch (error) {
    const message = errorText(error);
    console.error(
      JSON.stringify({ level: "error", msg: "file storage offsite copy failed", error: message }),
    );
    const lastOkAt = await lastOkFilesCopy(db).catch(() => null);
    if (runId)
      await db
        .update(backupRuns)
        .set({ status: "failed", finishedAt: now(), error: message })
        .where(eq(backupRuns.id, runId));
    else
      runId = (
        await db
          .insert(backupRuns)
          .values({ kind: "files", startedAt, finishedAt: now(), status: "failed", location, error: message })
          .returning({ id: backupRuns.id })
      )[0].id;
    const alert = await sendAlert(db, { kind: "files_failed", detail: message, lastOkAt });
    await recordAuditEvent(db, context, {
      section: "reports",
      action: "backup",
      entityType: "backup_runs",
      entityId: runId,
      summaryRu: `Копия файлов (фото, PDF) во внешнее хранилище не удалась: ${message}`,
      diff: { after: { kind: "files", location, error: message, alert } },
      result: "error",
      errorCode: "FILES_COPY_FAILED",
    });
    throw error;
  }
}

/** The storage buckets that have files in the offsite bucket. */
export async function offsiteFileBuckets(store: OffsiteStore, signal?: AbortSignal): Promise<string[]> {
  return (await store.folders(`${OFFSITE_FILES}/`, signal))
    .map((folder) => folder.slice(OFFSITE_FILES.length + 1, -1))
    .filter((bucket) => BUCKET_NAME.test(bucket))
    .sort();
}

export interface FilesRestoreOptions {
  driver: FilesCryptoDriver;
  /** The offsite bucket. */
  store: OffsiteStore;
  /** The storage bucket to write to (the app's, or another one for a trial restore). */
  target: OffsiteStore;
  /** The owner's private key line (`AGE-SECRET-KEY-1…`), from their key file. */
  identity: string;
  /** Which storage bucket's copy, when the offsite bucket holds more than one (`files/<bucket>/`). */
  from?: string;
  /** Storage folders of erased clients (LGPD): their files are not restored (`foldersToLeaveOut`). */
  leaveOut?: ReadonlySet<string>;
  signal?: AbortSignal;
  onFile?: (key: string, index: number, total: number) => void;
}

export interface FilesRestoreResult {
  /** The storage bucket whose copy was restored. */
  from: string;
  /** The public key of the private key used. */
  publicKey: string;
  /** Files decrypted and written now. */
  restored: number;
  /** Files already in the target with the right size (a second run continues where one stopped). */
  skipped: number;
  /** Plaintext bytes written now. */
  bytes: number;
  /** Files left out: their client was erased (LGPD). */
  erased: number;
}

/**
 * Downloads, decrypts and writes the offsite copy of the file storage into `target`, only the
 * keys `target` does not have yet. Refuses before writing anything when the target holds a file
 * of the same name but another size (never overwrites), and never changes anything offsite.
 */
export async function restoreFilesFromOffsite(options: FilesRestoreOptions): Promise<FilesRestoreResult> {
  const { driver, store, target, signal } = options;
  const buckets = await offsiteFileBuckets(store, signal);
  let from = options.from;
  if (from === undefined) {
    if (buckets.length === 0) throw new Error("The offsite bucket holds no copy of the file storage");
    if (buckets.length > 1)
      throw new Error(
        `The offsite bucket holds files of ${buckets.length} storage buckets (${buckets.join(", ")}): pick one with --from`,
      );
    from = buckets[0];
  } else if (!buckets.includes(from)) throw new Error(`No files of storage bucket ${from} offsite`);

  const prefix = `${OFFSITE_FILES}/${from}/`;
  const files: { object: string; key: string; size: number }[] = [];
  const erasedOf = options.leaveOut ?? new Set<string>();
  let erased = 0;
  for (const [object, encrypted] of await store.list(prefix, signal)) {
    const size = object.endsWith(AGE_SUFFIX) ? plainSize(encrypted) : null;
    const key = object.slice(prefix.length, -AGE_SUFFIX.length);
    if (size === null || key === "")
      throw new Error(`Unexpected object in the offsite bucket, refusing to restore: ${object}`);
    if (inFolders(key, erasedOf)) erased += 1;
    else files.push({ object, key, size });
  }
  files.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  const existing = await target.list("", signal);
  const different = files.filter((f) => existing.has(f.key) && existing.get(f.key) !== f.size);
  if (different.length > 0)
    throw new Error(
      `${target.label} already holds ${different.length} file(s) of the same name but another size (e.g. ${different[0].key}): nothing was written; restore into an empty bucket with --to-bucket <name>`,
    );

  const session = await driver.openDecrypt(options.identity, signal);
  try {
    let restored = 0;
    let skipped = 0;
    let bytes = 0;
    for (const [index, file] of files.entries()) {
      options.onFile?.(file.key, index + 1, files.length);
      if (existing.get(file.key) === file.size) {
        skipped += 1;
        continue;
      }
      const body = exactly(
        session.decrypt(await store.get(file.object, signal), signal),
        file.size,
        file.key,
      );
      try {
        await upload(target, file.key, body, file.size, signal, contentTypeOf(file.key));
      } catch (error) {
        if (/no identity matched/.test(errorText(error)))
          throw new Error(
            "This key file does not open the offsite files: they were encrypted to another age key (BACKUP_AGE_RECIPIENT at the time)",
          );
        throw new Error(`Restore of ${file.key} failed: ${errorText(error)}`);
      }
      restored += 1;
      bytes += file.size;
    }
    const written = await target.list("", signal);
    const wrong = files.filter((f) => written.get(f.key) !== f.size);
    if (wrong.length > 0)
      throw new Error(`${wrong.length} restored file(s) have the wrong size: ${wrong[0].key}`);
    return { from, publicKey: session.publicKey, restored, skipped, bytes, erased };
  } finally {
    await session.close();
  }
}
