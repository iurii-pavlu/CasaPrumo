/**
 * `backup_retention` (B-36b part 2b, docs/BACKEND.md §9, docs/adr/0013-backups-offsite.md):
 * every day at 03:52, deletes the base backups and WAL files that the 7 daily / 4 weekly /
 * 12 monthly rule no longer keeps, first in the local store, then in the offsite bucket.
 *
 * Only after a successful `backup_verify` of the same day, so a broken newest backup never costs
 * the older ones; the backup that check passed is always kept. Offsite, it never deletes a file
 * the local store still holds (the copy would send it again) and keeps every backup whose time
 * it cannot tell. A failure alerts the owner; the next day's run tries again.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { backupRuns } from "@/db/schema";
import { recordAuditEvent, systemContext, type AuditContext } from "@/server/audit";
import { errorText } from "@/server/jobs/runner";
import { JOBS_TIME_ZONE } from "@/server/jobs/types";
import { localDay, readOffsiteSettings, type OffsiteSettings } from "./config";
import { AGE_SUFFIX, offsiteKey, OFFSITE_PG } from "./offsite";
import { S3OffsiteStore, type OffsiteStore } from "./offsite-store";
import {
  backupsInFiles,
  planRetention,
  RETENTION,
  type RetentionBackup,
  type RetentionPlan,
} from "./retention-plan";
import { sendAlert } from "./service";
import type { BackupDb, BackupDriver, OffsiteDriver, RetentionDriver } from "./types";
import { BASE_BACKUP_FOLDER, isBackupFilePath } from "./walg";

export interface RetentionOptions {
  driver: BackupDriver & OffsiteDriver & RetentionDriver;
  /** Tests pass an in-memory bucket; by default the bucket of the BACKUP_S3_* variables. */
  store?: (settings: OffsiteSettings) => OffsiteStore;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  signal?: AbortSignal;
  context?: AuditContext;
  /** Plan only: delete nothing, write nothing (`npm run backup -- retention --dry-run`). */
  dryRun?: boolean;
}

export interface StoreOutcome {
  /** `local` or the bucket (`host/bucket`). */
  label: string;
  keep: string[];
  drop: string[];
  /** Files (objects) deleted, or to delete on a dry run. */
  files: number;
  walFiles: number;
  walSkipped: string | null;
}

export type RetentionResult =
  | { state: "skipped"; reason: string }
  | { state: "ok"; dryRun: boolean; verified: string; local: StoreOutcome; offsite: StoreOutcome | null };

const outcome = (label: string, plan: RetentionPlan): StoreOutcome => ({
  label,
  keep: plan.keep,
  drop: plan.drop,
  files: plan.delete.length,
  walFiles: plan.walDeleted,
  walSkipped: plan.walSkipped,
});

/** The backup today's successful `verify` passed, or why retention must not run. */
async function verifiedToday(
  db: BackupDb,
  now: Date,
  target: string,
): Promise<{ ok: true; name: string } | { ok: false; reason: string }> {
  const [row] = await db
    .select({ status: backupRuns.status, startedAt: backupRuns.startedAt, location: backupRuns.location })
    .from(backupRuns)
    .where(eq(backupRuns.kind, "verify"))
    .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
    .limit(1);
  if (!row) return { ok: false, reason: "the daily backup check has never run" };
  if (localDay(row.startedAt, JOBS_TIME_ZONE) !== localDay(now, JOBS_TIME_ZONE))
    return { ok: false, reason: "the daily backup check has not run today" };
  if (row.status !== "ok") return { ok: false, reason: "today's backup check did not pass" };
  const prefix = `${target}:pg/${BASE_BACKUP_FOLDER}/`;
  const name = row.location?.startsWith(prefix) ? row.location.slice(prefix.length) : null;
  if (!name) return { ok: false, reason: "today's backup check names no backup" };
  return { ok: true, name };
}

/** Finish times of backups from their `full` rows (for backups no longer in the local store). */
async function recordedTimes(
  db: BackupDb,
  target: string,
  names: readonly string[],
): Promise<Map<string, Date>> {
  if (names.length === 0) return new Map();
  const locations = names.map((n) => `${target}:pg/${BASE_BACKUP_FOLDER}/${n}`);
  const rows = await db
    .select({ location: backupRuns.location, finishedAt: backupRuns.finishedAt })
    .from(backupRuns)
    .where(
      and(eq(backupRuns.kind, "full"), eq(backupRuns.status, "ok"), inArray(backupRuns.location, locations)),
    );
  const times = new Map<string, Date>();
  const prefix = `${target}:pg/${BASE_BACKUP_FOLDER}/`;
  for (const row of rows)
    if (row.location && row.finishedAt) times.set(row.location.slice(prefix.length), row.finishedAt);
  return times;
}

/**
 * One run of retention. Returns `skipped` (and records it) when today's check did not pass;
 * throws after recording and alerting when a delete fails.
 */
export async function runBackupRetention(db: BackupDb, options: RetentionOptions): Promise<RetentionResult> {
  const now = options.now ?? (() => new Date());
  const context = options.context ?? systemContext("job");
  const { driver, signal } = options;
  const dryRun = options.dryRun === true;
  const at = now();
  let stage = "local";
  try {
    const verified = await verifiedToday(db, at, driver.target);
    if (!verified.ok) {
      if (!dryRun)
        await recordAuditEvent(db, context, {
          section: "reports",
          action: "backup",
          entityType: "backup_runs",
          entityId: "retention",
          summaryRu: `Старые бэкапы не удалялись: ${
            verified.reason === "today's backup check did not pass"
              ? "сегодняшняя проверка бэкапа не пройдена"
              : "сегодня не было успешной проверки бэкапа"
          }`,
          diff: { after: { kind: "retention", skipped: verified.reason } },
        });
      return { state: "skipped", reason: verified.reason };
    }

    // Local store.
    const list = await driver.listBase(signal);
    const localBackups: RetentionBackup[] = list.map((b) => ({
      name: b.name,
      finishTime: b.finishTime,
      ...(b.finishLsn === undefined ? {} : { finishLsn: b.finishLsn }),
    }));
    const localFiles = (await driver.listFiles(driver.prefix, signal)).map((f) => f.path);
    const localPlan = planRetention(localFiles, localBackups, JOBS_TIME_ZONE, new Set([verified.name]));
    if (!dryRun) await driver.remove(localPlan.delete, localPlan.drop, signal);
    const local = outcome(driver.target, localPlan);

    // Offsite bucket.
    stage = "offsite";
    let offsite: StoreOutcome | null = null;
    const settings = readOffsiteSettings(options.env);
    if (settings) {
      const store = (options.store ?? ((s) => new S3OffsiteStore(s)))(settings);
      const systemId = await driver.systemIdentifier(signal);
      const prefix = `${OFFSITE_PG}/${systemId}/`;
      const remote = [...(await store.list(prefix, signal)).keys()]
        .filter((key) => key.endsWith(AGE_SUFFIX))
        .map((key) => key.slice(prefix.length, -AGE_SUFFIX.length))
        .filter(isBackupFilePath);
      const names = backupsInFiles(remote);
      const known = new Map(localBackups.map((b) => [b.name, b]));
      const times = await recordedTimes(
        db,
        driver.target,
        names.filter((n) => !known.has(n)),
      );
      // A restore back in time forgets the `full` rows of the backups made since: they count from
      // their upload, a few minutes after they were finished. Without a time they would stay for ever.
      const undated = names.some((n) => !known.has(n) && !times.has(n));
      const uploaded = undated ? await store.uploadedAt(`${prefix}${BASE_BACKUP_FOLDER}/`, signal) : null;
      const uploadOf = (name: string) =>
        uploaded?.get(offsiteKey(systemId, `${BASE_BACKUP_FOLDER}/${name}_backup_stop_sentinel.json`)) ??
        null;
      const offsiteBackups: RetentionBackup[] = names.map(
        (name) => known.get(name) ?? { name, finishTime: times.get(name) ?? uploadOf(name) },
      );
      // What the local store still holds stays offsite too, or the copy would send it again.
      const removed = new Set(localPlan.delete);
      const stillLocal = new Set(localFiles.filter((path) => !removed.has(path)));
      const protect = new Set([verified.name, ...localPlan.keep]);
      const plan = planRetention(remote, offsiteBackups, JOBS_TIME_ZONE, protect);
      const deletable = plan.delete.filter((path) => !stillLocal.has(path));
      const remotePlan: RetentionPlan = {
        ...plan,
        delete: deletable,
        walDeleted: deletable.filter((path) => path.startsWith("wal_005/")).length,
      };
      if (!dryRun)
        await store.delete(
          remotePlan.delete.map((path) => offsiteKey(systemId, path)),
          signal,
        );
      offsite = outcome(store.label, remotePlan);
    }

    const deleted = local.files + (offsite?.files ?? 0);
    if (!dryRun && deleted > 0) {
      const part = (o: StoreOutcome) =>
        `${o.drop.length} бэкап(ов) и ${o.walFiles} файл(ов) WAL, всего ${o.files} файл(ов)`;
      await recordAuditEvent(db, context, {
        section: "reports",
        action: "backup",
        entityType: "backup_runs",
        entityId: "retention",
        summaryRu: `Удалены старые бэкапы (храним ${RETENTION.daily} дневных, ${RETENTION.weekly} недельных, ${RETENTION.monthly} месячных): на этом компьютере ${part(local)}${offsite ? `; во внешнем хранилище ${part(offsite)}` : ""}`,
        diff: {
          after: {
            kind: "retention",
            verified: verified.name,
            local: {
              drop: local.drop,
              files: local.files,
              walFiles: local.walFiles,
              walSkipped: local.walSkipped,
            },
            offsite: offsite && {
              drop: offsite.drop,
              files: offsite.files,
              walFiles: offsite.walFiles,
              walSkipped: offsite.walSkipped,
            },
          },
        },
      });
    }
    return { state: "ok", dryRun, verified: verified.name, local, offsite };
  } catch (error) {
    const message = `${stage === "local" ? "local store" : "offsite bucket"}: ${errorText(error)}`;
    console.error(JSON.stringify({ level: "error", msg: "backup retention failed", error: message }));
    if (dryRun) throw error;
    const alert = await sendAlert(db, { kind: "retention_failed", detail: message });
    await recordAuditEvent(db, context, {
      section: "reports",
      action: "backup",
      entityType: "backup_runs",
      entityId: "retention",
      summaryRu: `Не удалось удалить старые бэкапы: ${message}`,
      diff: { after: { kind: "retention", error: message, alert } },
      result: "error",
      errorCode: "BACKUP_RETENTION_FAILED",
    });
    throw error;
  }
}
