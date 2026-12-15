/**
 * Watching continuous WAL archiving (B-36a, docs/BACKEND.md §9: lose at most ~5 minutes).
 * PostgreSQL archives each WAL file itself (`archive_command` → `wal-g wal-push`); a file waits
 * when the command fails (backup disk full, volume missing). The check reads PostgreSQL's own
 * counters, so it needs no Docker access.
 */
import { sql } from "drizzle-orm";
import type { ArchiverStatus, BackupDb } from "./types";

/** `archive_timeout` in docker-compose.yml: a WAL file is closed at least this often while data changes. */
export const ARCHIVE_TIMEOUT_MS = 5 * 60 * 1000;
/** A WAL file waiting longer than this (two archive periods) breaks the ~5 minute promise. */
export const WAL_LAG_LIMIT_MS = 2 * ARCHIVE_TIMEOUT_MS;

const toDate = (value: unknown): Date | null =>
  value === null || value === undefined ? null : new Date(value as string);

/** Reads `pg_stat_archiver`, plus the waiting files when the login may list them (superuser or pg_monitor). */
export async function readArchiverStatus(db: BackupDb): Promise<ArchiverStatus> {
  const stats = await db.execute<Record<string, unknown>>(sql`
    select current_setting('archive_mode') as archive_mode,
           archived_count, last_archived_wal, last_archived_time,
           failed_count, last_failed_wal, last_failed_time,
           (pg_has_role(current_user, 'pg_monitor', 'USAGE')
             or (select rolsuper from pg_roles where rolname = current_user)) as may_list
    from pg_stat_archiver`);
  const row = stats.rows[0];
  let waitingCount: number | null = null;
  let oldestWaitingAt: Date | null = null;
  if (row.may_list === true) {
    const waiting = await db.execute<{ n: number; oldest: string | null }>(sql`
      select count(*)::int as n, min(modification) as oldest
      from pg_ls_archive_statusdir() where name like '%.ready'`);
    waitingCount = waiting.rows[0].n;
    oldestWaitingAt = toDate(waiting.rows[0].oldest);
  }
  return {
    archiveMode: String(row.archive_mode),
    archivedCount: Number(row.archived_count),
    lastArchivedWal: (row.last_archived_wal as string | null) ?? null,
    lastArchivedAt: toDate(row.last_archived_time),
    failedCount: Number(row.failed_count),
    lastFailedWal: (row.last_failed_wal as string | null) ?? null,
    lastFailedAt: toDate(row.last_failed_time),
    waitingCount,
    oldestWaitingAt,
  };
}

export type WalHealth =
  | { ok: true; lagSeconds: number }
  | { ok: false; reason: "archiving_off" | "waiting" | "failing"; message: string };

const hhmm = (at: Date) => at.toISOString().slice(11, 16) + " UTC";

/** Whether archiving keeps the ~5 minute promise at `now`. Pure, unit-tested. */
export function evaluateWal(status: ArchiverStatus, now: Date): WalHealth {
  if (status.archiveMode !== "on" && status.archiveMode !== "always")
    return {
      ok: false,
      reason: "archiving_off",
      message: `WAL archiving is off (archive_mode=${status.archiveMode}): the database does not run with the backup settings of docker-compose.yml`,
    };
  const lastError = status.lastFailedAt
    ? `; last error at ${hhmm(status.lastFailedAt)} on ${status.lastFailedWal}`
    : "";
  if (status.oldestWaitingAt !== null) {
    const age = now.getTime() - status.oldestWaitingAt.getTime();
    if (age > WAL_LAG_LIMIT_MS)
      return {
        ok: false,
        reason: "waiting",
        message: `${status.waitingCount} WAL file(s) not archived, the oldest since ${hhmm(status.oldestWaitingAt)}${lastError}`,
      };
    return { ok: true, lagSeconds: Math.max(0, Math.round(age / 1000)) };
  }
  // Without the waiting list: the last attempt failed and nothing was archived for a while.
  const failingNow =
    status.lastFailedAt !== null &&
    (status.lastArchivedAt === null || status.lastFailedAt > status.lastArchivedAt) &&
    (status.lastArchivedAt === null || now.getTime() - status.lastArchivedAt.getTime() > WAL_LAG_LIMIT_MS);
  if (failingNow)
    return {
      ok: false,
      reason: "failing",
      message: `WAL archiving fails${lastError}; last success ${status.lastArchivedAt ? `at ${hhmm(status.lastArchivedAt)}` : "never"}`,
    };
  return { ok: true, lagSeconds: 0 };
}
