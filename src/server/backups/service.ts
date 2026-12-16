/**
 * The backup work of the worker jobs (B-36a, docs/BACKEND.md §9): the nightly base backup,
 * the WAL archive watch and the 04:00 "no backup yet" check. Each writes `backup_runs` and the
 * activity journal; failures alert the owner on Telegram (alerts.ts).
 */
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { backupRuns } from "@/db/schema";
import { recordAuditEvent, systemContext, type AuditContext } from "@/server/audit";
import { errorText } from "@/server/jobs/runner";
import { JOBS_TIME_ZONE } from "@/server/jobs/types";
import type { TelegramClient } from "@/server/telegram";
import { notifyOwner, type AlertResult } from "./alerts";
import { localDay, readOffsiteState, type OffsiteState } from "./config";
import { evaluateWal, readArchiverStatus, type WalHealth } from "./wal";
import { BASE_BACKUP_FOLDER, manifestChecksum, WAL_FOLDER } from "./walg";
import type { ArchiverStatus, BackupDb, BackupDriver, BaseBackup } from "./types";

/** Gives the Telegram client at the moment an alert is sent (the bot token may change meanwhile). */
export type ClientProvider = (db: BackupDb) => Promise<TelegramClient>;

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;

/**
 * A base backup still `running` after this long was cut off (worker or PC stopped; the job's own
 * timeout is 2 h). The next run marks it failed, so `backup_runs` never shows one running forever.
 */
export const STALE_RUN_MS = 3 * 60 * 60 * 1000;

/** Last successful base backup (`backup_runs` kind `full`), or null. */
async function lastOkFull(db: BackupDb): Promise<Date | null> {
  const [row] = await db
    .select({ finishedAt: backupRuns.finishedAt })
    .from(backupRuns)
    .where(and(eq(backupRuns.kind, "full"), eq(backupRuns.status, "ok")))
    .orderBy(desc(backupRuns.finishedAt))
    .limit(1);
  return row?.finishedAt ?? null;
}

export interface BaseBackupOptions {
  driver: BackupDriver;
  /** `schedule` reuses a backup already made for today (a retry after a crash); `manual` always makes a new one. */
  source: "schedule" | "manual";
  /** 1 for the first try; shown in the alert. */
  attempt: number;
  /** True on the job's last attempt: a failure then alerts the owner. */
  alertOnFailure: boolean;
  client: ClientProvider;
  now?: () => Date;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  context?: AuditContext;
}

export interface BaseBackupResult {
  runId: string;
  backup: BaseBackup;
  checksum: string;
  /** True when a scheduled retry found today's backup already made and only recorded it. */
  reused: boolean;
  offsite: OffsiteState;
}

/**
 * Makes a base backup and records it: a `running` row in `backup_runs` first, then `ok` with the
 * size, location and checksum, or `failed` with the error. Idempotent for the scheduled job: a
 * retry finds the backup WAL-G already made for today (by the `day` attached to it) instead of
 * making a second one. Throws on failure, after recording it, so pg-boss retries.
 */
export async function runBaseBackup(db: BackupDb, options: BaseBackupOptions): Promise<BaseBackupResult> {
  const now = options.now ?? (() => new Date());
  const context = options.context ?? systemContext(options.source === "manual" ? "system" : "job");
  const startedAt = now();
  const day = localDay(startedAt, JOBS_TIME_ZONE);
  await db
    .update(backupRuns)
    .set({
      status: "failed",
      finishedAt: startedAt,
      error: "Interrupted: the worker or the PC stopped before it finished",
    })
    .where(
      and(
        eq(backupRuns.kind, "full"),
        eq(backupRuns.status, "running"),
        lt(backupRuns.startedAt, new Date(startedAt.getTime() - STALE_RUN_MS)),
      ),
    );
  const [run] = await db
    .insert(backupRuns)
    .values({ kind: "full", startedAt, location: options.driver.target })
    .returning({ id: backupRuns.id });

  try {
    const offsite = readOffsiteState(options.env);
    const { driver, signal } = options;
    let backup =
      options.source === "schedule"
        ? (await driver.listBase(signal)).find(
            (b) => b.userData?.day === day && b.userData.source === "schedule",
          )
        : undefined;
    const reused = backup !== undefined;
    if (!backup) {
      await driver.pushBase({ day, runId: run.id, source: options.source }, signal);
      backup = (await driver.listBase(signal)).find((b) => b.userData?.runId === run.id);
      if (!backup)
        throw new Error("wal-g backup-push finished, but the new backup is not in wal-g backup-list");
    }
    const checksum = manifestChecksum(await driver.manifest(backup.name, signal), driver.baseBackupRoot);
    const location = `${driver.target}:pg/${BASE_BACKUP_FOLDER}/${backup.name}`;
    await db
      .update(backupRuns)
      .set({ status: "ok", finishedAt: now(), sizeBytes: backup.compressedSize, location, checksum })
      .where(eq(backupRuns.id, run.id));
    await recordAuditEvent(db, context, {
      section: "reports",
      action: "backup",
      entityType: "backup_runs",
      entityId: run.id,
      summaryRu: `Бэкап базы готов: ${backup.name}, ${mb(backup.compressedSize)}${reused ? " (уже был сделан сегодня, записан повтором)" : ""}`,
      diff: {
        after: {
          kind: "full",
          name: backup.name,
          sizeBytes: backup.compressedSize,
          databaseBytes: backup.uncompressedSize,
          location,
          checksum,
          reused,
          offsite: offsite.state,
        },
      },
    });
    return { runId: run.id, backup, checksum, reused, offsite };
  } catch (error) {
    const message = errorText(error);
    await db
      .update(backupRuns)
      .set({ status: "failed", finishedAt: now(), error: message })
      .where(eq(backupRuns.id, run.id));
    let alert: AlertResult | null = null;
    if (options.alertOnFailure) {
      const lastOkAt = await lastOkFull(db);
      alert = await sendAlert(db, options.client, {
        kind: "backup_failed",
        error: message,
        attempts: options.attempt,
        lastOkAt,
      });
    }
    await recordAuditEvent(db, context, {
      section: "reports",
      action: "backup",
      entityType: "backup_runs",
      entityId: run.id,
      summaryRu: `Бэкап базы не удался: ${message}`,
      diff: { after: { kind: "full", error: message, alert } },
      result: "error",
      errorCode: "BACKUP_FAILED",
    });
    throw error;
  }
}

/** Resolves the client and sends; a client that cannot be built (bad token config) is logged, not thrown. */
/** Sends a backup alert with the client of the moment; never throws. */
export async function sendAlert(
  db: BackupDb,
  client: ClientProvider,
  alert: Parameters<typeof notifyOwner>[2],
) {
  try {
    return await notifyOwner(db, await client(db), alert);
  } catch (error) {
    console.error(
      JSON.stringify({ level: "error", msg: "backup alert: no Telegram client", error: errorText(error) }),
    );
    return { recipients: 0, sent: 0, provider: "none" } satisfies AlertResult;
  }
}

export interface WalCheckOptions {
  client: ClientProvider;
  now?: () => Date;
  /** Tests pass a fixed status; the job reads PostgreSQL. */
  readStatus?: (db: BackupDb) => Promise<ArchiverStatus>;
}

export interface WalCheckResult {
  health: WalHealth;
  /** True when the state changed since the last check and was recorded (and alerted). */
  changed: boolean;
}

/**
 * Checks WAL archiving. `backup_runs` gets a `wal` row, a journal entry and a Telegram message
 * only when the state changes (ok → failed alerts, failed → ok says it works again), so a check
 * every few minutes does not fill the tables or the owner's phone. The first check records the
 * starting state.
 */
export async function checkWalArchiving(db: BackupDb, options: WalCheckOptions): Promise<WalCheckResult> {
  const now = (options.now ?? (() => new Date()))();
  const health = evaluateWal(await (options.readStatus ?? readArchiverStatus)(db), now);
  const [last] = await db
    .select({ status: backupRuns.status })
    .from(backupRuns)
    .where(eq(backupRuns.kind, "wal"))
    // id (UUIDv7, time-ordered) breaks a tie between two checks in the same millisecond.
    .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
    .limit(1);
  const status = health.ok ? "ok" : "failed";
  if (last?.status === status) return { health, changed: false };

  await db.insert(backupRuns).values({
    kind: "wal",
    startedAt: now,
    finishedAt: now,
    status,
    location: `local:pg/${WAL_FOLDER}`,
    error: health.ok ? null : health.message,
  });
  let alert: AlertResult | null = null;
  if (!health.ok)
    alert = await sendAlert(db, options.client, { kind: "wal_failing", detail: health.message });
  else if (last?.status === "failed") alert = await sendAlert(db, options.client, { kind: "wal_recovered" });
  await recordAuditEvent(db, systemContext("job"), {
    section: "reports",
    action: "backup",
    entityType: "backup_runs",
    entityId: "wal",
    summaryRu: health.ok
      ? last
        ? "Архив WAL снова работает"
        : "Архив WAL работает"
      : `Архив WAL не работает: ${health.message}`,
    diff: { after: { kind: "wal", ...health, alert } },
    ...(health.ok ? {} : { result: "error" as const, errorCode: "WAL_ARCHIVE_FAILING" }),
  });
  return { health, changed: true };
}

export interface OverdueCheckOptions {
  client: ClientProvider;
  now?: () => Date;
}

/**
 * 04:00 check (BACKEND §9): is there a successful base backup that started today (São Paulo)?
 * If not, the owner gets a Telegram message, also when the 03:00 job never ran (worker or PC off).
 */
export async function checkBackupOverdue(
  db: BackupDb,
  options: OverdueCheckOptions,
): Promise<{ ok: boolean; alert: AlertResult | null }> {
  const now = (options.now ?? (() => new Date()))();
  const dayStart = sql`(date_trunc('day', ${now.toISOString()}::timestamptz at time zone ${JOBS_TIME_ZONE}) at time zone ${JOBS_TIME_ZONE})`;
  const today = await db
    .select({ status: backupRuns.status })
    .from(backupRuns)
    .where(and(eq(backupRuns.kind, "full"), gte(backupRuns.startedAt, dayStart)));
  const ok = today.some((r) => r.status === "ok");
  const running = today.some((r) => r.status === "running");
  let alert: AlertResult | null = null;
  if (!ok)
    alert = await sendAlert(db, options.client, {
      kind: "backup_overdue",
      running,
      lastOkAt: await lastOkFull(db),
    });
  await recordAuditEvent(db, systemContext("job"), {
    section: "reports",
    action: "backup",
    entityType: "backup_runs",
    entityId: "full",
    summaryRu: ok
      ? "Проверка 04:00: бэкап базы за сегодня есть"
      : "Проверка 04:00: бэкапа базы за сегодня нет",
    diff: { after: { kind: "full", day: localDay(now, JOBS_TIME_ZONE), ok, running, alert } },
    ...(ok ? {} : { result: "error" as const, errorCode: "BACKUP_OVERDUE" }),
  });
  return { ok, alert };
}
