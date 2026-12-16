/**
 * `backup_verify` (B-36b part 2, docs/BACKEND.md §9): every day at 03:40, after the 03:00 base
 * backup, checks the newest base backup: it is recent, its files still give the checksum recorded
 * when it was made, its size is plausible next to the one before, and, with the offsite copy on,
 * every file it needs (its own and its WAL) is in the bucket with the right encrypted size.
 * One `backup_runs` row (kind `verify`) and one journal entry per run; a failed check alerts the
 * owner. Retention (next step of B-36b) will delete old backups only after a successful verify.
 */
import { and, desc, eq } from "drizzle-orm";
import { backupRuns } from "@/db/schema";
import { recordAuditEvent, systemContext, type AuditContext } from "@/server/audit";
import { errorText } from "@/server/jobs/runner";
import { encryptedSize } from "./age";
import { readOffsiteSettings, type OffsiteSettings } from "./config";
import { offsiteKey, OFFSITE_PG } from "./offsite";
import { S3OffsiteStore, type OffsiteStore } from "./offsite-store";
import { sendAlert, type ClientProvider } from "./service";
import type { BackupDb, BackupDriver, BaseBackup, LocalFile, OffsiteDriver } from "./types";
import {
  BASE_BACKUP_FOLDER,
  backupWalRange,
  manifestChecksum,
  walSegmentOfPath,
  walSegmentsBetween,
  WAL_FOLDER,
} from "./walg";

/** BACKEND.md server alerts: "backup older than 26 h". */
export const MAX_BACKUP_AGE_MS = 26 * 60 * 60 * 1000;
/** A backup less than half the size of the one before is suspicious (data or files missing). */
export const MIN_SIZE_RATIO = 0.5;

export type VerifyCheckName = "fresh" | "checksum" | "size" | "offsite";

export interface VerifyCheck {
  name: VerifyCheckName;
  ok: boolean;
  /** Short English detail for the log and the journal; null when there is nothing to add. */
  detail: string | null;
  /** True when the check did not apply (offsite copy off). */
  skipped?: boolean;
}

/** `fresh`: the newest base backup finished less than 26 hours ago. */
export function freshCheck(backup: BaseBackup, now: Date): VerifyCheck {
  const age = now.getTime() - backup.finishTime.getTime();
  const hours = Math.floor(age / 3_600_000);
  return age <= MAX_BACKUP_AGE_MS
    ? { name: "fresh", ok: true, detail: null }
    : { name: "fresh", ok: false, detail: `the newest base backup is ${hours} h old` };
}

/** `size`: not empty, and at least half the size of the backup before it. */
export function sizeCheck(backup: BaseBackup, previous: BaseBackup | null): VerifyCheck {
  if (backup.compressedSize <= 0 || backup.uncompressedSize <= 0)
    return { name: "size", ok: false, detail: `${backup.name} is empty` };
  if (previous && backup.compressedSize < previous.compressedSize * MIN_SIZE_RATIO)
    return {
      name: "size",
      ok: false,
      detail: `${backup.name} is ${backup.compressedSize} bytes, less than half of ${previous.name} (${previous.compressedSize} bytes)`,
    };
  return { name: "size", ok: true, detail: null };
}

/**
 * Local files one base backup needs to be restored on its own: its folder, its sentinel and its
 * WAL files (the `.backup` label included). Paths relative to the store's root.
 */
export function filesOfBackup(
  backup: Pick<BaseBackup, "name" | "finishLsn">,
  local: readonly LocalFile[],
): LocalFile[] {
  const { first, last } = backupWalRange(backup);
  return local.filter((file) => {
    if (file.path.startsWith(`${BASE_BACKUP_FOLDER}/${backup.name}/`)) return true;
    if (file.path === `${BASE_BACKUP_FOLDER}/${backup.name}_backup_stop_sentinel.json`) return true;
    const segment = walSegmentOfPath(file.path);
    return segment !== null && segment >= first && segment <= last;
  });
}

/**
 * WAL files of the backup's range that are not in the local archive at all: without them the
 * backup cannot be restored, and `filesOfBackup` (which lists only what exists) would not notice.
 */
export function walGaps(
  backup: Pick<BaseBackup, "name" | "finishLsn">,
  local: readonly LocalFile[],
): string[] {
  const { first, last } = backupWalRange(backup);
  const present = new Set(
    local
      .filter((file) => !file.path.includes(".backup."))
      .map((file) => walSegmentOfPath(file.path))
      .filter((segment): segment is string => segment !== null),
  );
  return walSegmentsBetween(first, last).filter((segment) => !present.has(segment));
}

/**
 * `offsite`: every file of `needed` is in the bucket (keys of `remote`) with the size age gives
 * it. Returns the paths that are missing or of another size.
 */
export function missingOffsite(
  needed: readonly LocalFile[],
  remote: ReadonlyMap<string, number>,
  systemId: string,
): string[] {
  return needed
    .filter((file) => remote.get(offsiteKey(systemId, file.path)) !== encryptedSize(file.size))
    .map((file) => file.path);
}

export interface VerifyOptions {
  driver: BackupDriver & OffsiteDriver;
  client: ClientProvider;
  /** Tests pass an in-memory bucket; by default the bucket of the BACKUP_S3_* variables. */
  store?: (settings: OffsiteSettings) => OffsiteStore;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  signal?: AbortSignal;
  context?: AuditContext;
}

export interface VerifyResult {
  runId: string;
  /** The base backup checked, or null when there is none. */
  backup: string | null;
  ok: boolean;
  checks: VerifyCheck[];
}

const SUMMARY: Record<VerifyCheckName, string> = {
  fresh: "свежий",
  checksum: "файлы совпадают",
  size: "размер в норме",
  offsite: "копия во внешнем хранилище полная",
};

/** Recorded checksum of a base backup (B-36a wrote it with the `full` row), or null. */
async function recordedChecksum(db: BackupDb, location: string): Promise<string | null> {
  const [row] = await db
    .select({ checksum: backupRuns.checksum })
    .from(backupRuns)
    .where(and(eq(backupRuns.kind, "full"), eq(backupRuns.status, "ok"), eq(backupRuns.location, location)))
    .orderBy(desc(backupRuns.finishedAt))
    .limit(1);
  return row?.checksum ?? null;
}

async function offsiteCheck(
  options: VerifyOptions & { db: BackupDb },
  backup: BaseBackup,
): Promise<VerifyCheck> {
  let settings: OffsiteSettings | null;
  try {
    settings = readOffsiteSettings(options.env);
  } catch (error) {
    return { name: "offsite", ok: false, detail: errorText(error) };
  }
  if (!settings) {
    // Off is normal on a PC that never had it. Off after it once worked means the BACKUP_*
    // variables were lost (an edited or replaced .env): backups silently stay on this machine.
    const [copied] = await options.db
      .select({ at: backupRuns.finishedAt })
      .from(backupRuns)
      .where(and(eq(backupRuns.kind, "offsite"), eq(backupRuns.status, "ok")))
      .orderBy(desc(backupRuns.finishedAt))
      .limit(1);
    return copied
      ? {
          name: "offsite",
          ok: false,
          detail: `the offsite copy is off (BACKUP_* variables empty), but it worked before (last copy ${copied.at?.toISOString() ?? "unknown"})`,
        }
      : { name: "offsite", ok: true, skipped: true, detail: "offsite copy is off" };
  }
  const { driver, signal } = options;
  const store = (options.store ?? ((s) => new S3OffsiteStore(s)))(settings);
  const systemId = await driver.systemIdentifier(signal);
  const [local, remote] = await Promise.all([
    driver.listFiles(driver.prefix, signal),
    store.list(`${OFFSITE_PG}/${systemId}/`, signal),
  ]);
  const needed = filesOfBackup(backup, local);
  const missing = [
    ...walGaps(backup, local).map((segment) => `${WAL_FOLDER}/${segment} (not archived)`),
    ...missingOffsite(needed, remote, systemId),
  ];
  if (missing.length === 0)
    return { name: "offsite", ok: true, detail: `${needed.length} file(s) in ${store.label}` };
  return {
    name: "offsite",
    ok: false,
    detail: `${missing.length} of ${needed.length} file(s) missing or of another size in ${store.label}: ${missing.slice(0, 3).join(", ")}`,
  };
}

/**
 * Checks the newest base backup and records the result. Never throws for a failed check (that
 * is a finding, recorded and alerted); throws only when the checks themselves could not run,
 * after recording that too.
 */
export async function runBackupVerify(db: BackupDb, options: VerifyOptions): Promise<VerifyResult> {
  const now = options.now ?? (() => new Date());
  const context = options.context ?? systemContext("job");
  const { driver, signal } = options;
  const startedAt = now();
  const [run] = await db
    .insert(backupRuns)
    .values({ kind: "verify", startedAt, location: driver.target })
    .returning({ id: backupRuns.id });

  let backup: BaseBackup | null = null;
  const checks: VerifyCheck[] = [];
  let checksum: string | null = null;
  try {
    const list = await driver.listBase(signal);
    backup = list.at(-1) ?? null;
    if (!backup) checks.push({ name: "fresh", ok: false, detail: "there is no base backup" });
    else {
      checks.push(freshCheck(backup, startedAt));
      const location = `${driver.target}:pg/${BASE_BACKUP_FOLDER}/${backup.name}`;
      checksum = manifestChecksum(await driver.manifest(backup.name, signal), driver.baseBackupRoot);
      const recorded = await recordedChecksum(db, location);
      checks.push(
        recorded === null
          ? { name: "checksum", ok: false, detail: `no checksum was recorded for ${backup.name}` }
          : recorded === checksum
            ? { name: "checksum", ok: true, detail: null }
            : {
                name: "checksum",
                ok: false,
                detail: `${backup.name}: files changed since the backup was made`,
              },
      );
      checks.push(sizeCheck(backup, list.at(-2) ?? null));
      checks.push(await offsiteCheck({ ...options, db }, backup));
    }
  } catch (error) {
    const message = errorText(error);
    await db
      .update(backupRuns)
      .set({ status: "failed", finishedAt: now(), error: message })
      .where(eq(backupRuns.id, run.id));
    const alert = await sendAlert(db, options.client, {
      kind: "verify_failed",
      backup: backup?.name ?? null,
      failed: [],
      detail: message,
    });
    await recordAuditEvent(db, context, {
      section: "reports",
      action: "backup",
      entityType: "backup_runs",
      entityId: run.id,
      summaryRu: `Проверка бэкапа не выполнена: ${message}`,
      diff: { after: { kind: "verify", backup: backup?.name ?? null, error: message, alert } },
      result: "error",
      errorCode: "BACKUP_VERIFY_FAILED",
    });
    throw error;
  }

  const failed = checks.filter((c) => !c.ok);
  const ok = failed.length === 0;
  const problems = failed.map((c) => c.detail ?? c.name);
  await db
    .update(backupRuns)
    .set({
      status: ok ? "ok" : "failed",
      finishedAt: now(),
      sizeBytes: backup?.compressedSize ?? null,
      location: backup ? `${driver.target}:pg/${BASE_BACKUP_FOLDER}/${backup.name}` : driver.target,
      checksum,
      error: ok ? null : problems.join("; "),
    })
    .where(eq(backupRuns.id, run.id));
  const alert = ok
    ? null
    : await sendAlert(db, options.client, {
        kind: "verify_failed",
        backup: backup?.name ?? null,
        failed: failed.map((c) => c.name),
        detail: problems.join("; "),
      });
  const passed = checks.filter((c) => c.ok && !c.skipped).map((c) => SUMMARY[c.name]);
  await recordAuditEvent(db, context, {
    section: "reports",
    action: "backup",
    entityType: "backup_runs",
    entityId: run.id,
    summaryRu: ok
      ? `Проверка бэкапа ${backup?.name}: ${passed.join(", ")}`
      : `Проверка бэкапа ${backup?.name ?? "—"} не пройдена: ${problems.join("; ")}`,
    diff: { after: { kind: "verify", backup: backup?.name ?? null, checks, alert } },
    ...(ok ? {} : { result: "error" as const, errorCode: "BACKUP_VERIFY_FAILED" }),
  });
  return { runId: run.id, backup: backup?.name ?? null, ok, checks };
}
