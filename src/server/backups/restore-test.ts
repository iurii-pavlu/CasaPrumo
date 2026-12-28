/**
 * `restore_test` (B-37a, docs/BACKEND.md §9 "Verification"): proves that a backup comes back as
 * a working database, not only that its files exist. On the first Sunday of the month at 04:00
 * (and with `npm run backup -- restore-test`) the newest base backup is restored into a scratch
 * PostgreSQL next to the live one, every archived WAL file is replayed, and the copy is compared
 * with the live database:
 *
 * - `starts`: the copy starts and answers queries (the backup and its WAL are complete);
 * - `journal`: the copy's newest journal entry has the same hash as the live entry of that `seq`,
 *   so the whole activity journal up to it is identical (BACKEND §8: the entries are chained);
 * - `recent` (local store only): the copy holds at least every journal entry written before the
 *   test began (the WAL archive is current: nothing older than the test is lost, RPO);
 * - `tables`: every key table is there; when nothing was journalled between the live snapshot
 *   and the copy's restore point, their row counts are equal.
 *
 * Row counts of all tables are kept with the result. One `backup_runs` row (kind `restore_test`,
 * the duration and the copy's size), one journal entry, and a Telegram alert to the owner when
 * the test fails or cannot run. The live database is only read; the copy is deleted afterwards.
 * The test waits for a running base backup, and refuses to start when the disk lacks room for
 * the copy plus a reserve for the live database.
 */
import { and, eq, gt, sql } from "drizzle-orm";
import { backupRuns } from "@/db/schema";
import { recordAuditEvent, systemContext, type AuditContext } from "@/server/audit";
import { errorText } from "@/server/jobs/runner";
import { sendAlert } from "./service";
import { restorePoint } from "./timelines";
import type { BackupDb, DatabaseSnapshot, RestoreTestDriver } from "./types";
import { BASE_BACKUP_FOLDER } from "./walg";

/** One line of JSON: the counts of every table of `public`, the newest journal entry, the size. */
export const SNAPSHOT_SQL = `select json_build_object(
  'tables', (select coalesce(json_object_agg(t.table_name,
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::bigint), '{}'::json)
    from information_schema.tables t where t.table_schema = 'public' and t.table_type = 'BASE TABLE'),
  'auditSeq', (select max(seq) from public.audit_events),
  'auditHash', (select hash from public.audit_events order by seq desc limit 1),
  'bytes', pg_database_size(current_database()))::text`;

/** Business tables whose rows must all come back (BACKEND §9 "key tables"). */
export const KEY_TABLES = [
  "users",
  "clients",
  "leads",
  "orders",
  "quotes",
  "jobs",
  "payments",
  "unmatched_payments",
  "ledger_entries",
  "payout_accruals",
  "settings",
  "audit_events",
] as const;

/** The live WAL must reach the archive within this, or the test runs on what is archived. */
export const ARCHIVE_WAIT_MS = 90_000;

/** A nightly base backup still running is waited for this long, then the test is refused. */
export const BACKUP_WAIT_MS = 90 * 60_000;
const BACKUP_POLL_MS = 60_000;
/** A `full` run started longer ago than this is a run that died without its row being closed. */
const BACKUP_STALE_MS = 3 * 3600_000;

/** Kept free beyond the copy: the live database must never run out of disk because of the test. */
export const RESTORE_DISK_RESERVE_BYTES = 2 * 1024 ** 3;

/**
 * Free disk the scratch copy needs before it is fetched: the base backup and the WAL replayed
 * into it can both reach the live database's size, plus a reserve for the live database.
 */
export function restoreFreeBytesNeeded(liveBytes: number): number {
  return 2 * Math.max(0, liveBytes) + RESTORE_DISK_RESERVE_BYTES;
}

export type RestoreCheckName = "starts" | "journal" | "recent" | "tables";

export interface RestoreCheck {
  name: RestoreCheckName;
  ok: boolean;
  detail: string | null;
  skipped?: boolean;
}

export function parseSnapshot(line: string): DatabaseSnapshot {
  const raw = JSON.parse(line) as {
    tables?: Record<string, unknown>;
    auditSeq?: unknown;
    auditHash?: unknown;
    bytes?: unknown;
  };
  const tables: Record<string, number> = {};
  for (const [name, count] of Object.entries(raw.tables ?? {})) {
    const n = Number(count);
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`Bad row count for ${name}`);
    tables[name] = n;
  }
  const seq = raw.auditSeq === null || raw.auditSeq === undefined ? null : Number(raw.auditSeq);
  if (seq !== null && !Number.isSafeInteger(seq)) throw new Error("Bad journal position");
  return {
    tables,
    auditSeq: seq,
    auditHash: typeof raw.auditHash === "string" ? raw.auditHash : null,
    bytes: Number(raw.bytes ?? 0),
  };
}

/**
 * The checks on a restored copy. `live` is the live database read before the restore,
 * `liveHashAt` the live journal hash at the copy's newest `seq` (null when there is none),
 * `local` whether the copy came from the live database's own store (so it must be current).
 */
export function compareRestore(
  live: DatabaseSnapshot,
  restored: DatabaseSnapshot,
  liveHashAt: string | null,
  local: boolean,
): RestoreCheck[] {
  const checks: RestoreCheck[] = [{ name: "starts", ok: true, detail: null }];

  if (restored.auditSeq === null)
    checks.push(
      live.auditSeq === null
        ? { name: "journal", ok: true, detail: "the journal is empty" }
        : { name: "journal", ok: false, detail: "the restored journal is empty" },
    );
  else if (liveHashAt === null)
    checks.push({
      name: "journal",
      ok: false,
      detail: `the restored journal reaches entry ${restored.auditSeq}, which the live journal does not have`,
    });
  else if (liveHashAt !== restored.auditHash)
    checks.push({
      name: "journal",
      ok: false,
      detail: `entry ${restored.auditSeq} differs from the live journal`,
    });
  else checks.push({ name: "journal", ok: true, detail: `identical up to entry ${restored.auditSeq}` });

  if (!local) checks.push({ name: "recent", ok: true, skipped: true, detail: "copy from another store" });
  else if ((restored.auditSeq ?? 0) >= (live.auditSeq ?? 0))
    checks.push({ name: "recent", ok: true, detail: null });
  else
    checks.push({
      name: "recent",
      ok: false,
      detail: `the copy ends at journal entry ${restored.auditSeq ?? 0}, the live journal had ${live.auditSeq} before the test`,
    });

  const missing = KEY_TABLES.filter((t) => t in live.tables && !(t in restored.tables));
  const unchanged = local && restored.auditSeq === live.auditSeq;
  const differ = unchanged
    ? KEY_TABLES.filter(
        (t) => t in live.tables && t in restored.tables && live.tables[t] !== restored.tables[t],
      )
    : [];
  if (missing.length > 0)
    checks.push({ name: "tables", ok: false, detail: `missing in the copy: ${missing.join(", ")}` });
  else if (differ.length > 0)
    checks.push({
      name: "tables",
      ok: false,
      detail: `row counts differ: ${differ.map((t) => `${t} ${restored.tables[t]} of ${live.tables[t]}`).join(", ")}`,
    });
  else
    checks.push({
      name: "tables",
      ok: true,
      detail: unchanged
        ? "row counts equal"
        : "row counts not compared: data changed since the restore point",
    });
  return checks;
}

export interface RestoreTestOptions {
  driver: RestoreTestDriver;
  /**
   * WAL-G store to restore from: the live store (default, `driver.prefix`) or a folder that
   * `npm run backup -- offsite-restore` filled (e.g. `/backups/offsite-restore`).
   */
  store?: string;
  now?: () => Date;
  signal?: AbortSignal;
  context?: AuditContext;
  /** Waits for the archive; tests pass their own. */
  sleep?: (ms: number) => Promise<void>;
}

export interface RestoreTestResult {
  runId: string;
  backup: string | null;
  ok: boolean;
  checks: RestoreCheck[];
  durationMs: number;
  replayedWal: number;
  live: DatabaseSnapshot | null;
  restored: DatabaseSnapshot | null;
}

const SUMMARY: Record<RestoreCheckName, string> = {
  starts: "база запускается",
  journal: "журнал совпадает",
  recent: "свежие данные на месте",
  tables: "таблицы на месте",
};

async function liveSnapshot(db: BackupDb): Promise<DatabaseSnapshot> {
  const result = await db.execute<{ snapshot: string }>(sql.raw(`select (${SNAPSHOT_SQL}) as snapshot`));
  return parseSnapshot(result.rows[0].snapshot);
}

/**
 * Closes the current WAL file and waits until the archive has it, so the copy can reach the
 * live state of this moment. Returns false when the archive did not catch up in time (the
 * `recent` check then says what is missing).
 */
async function archiveNow(db: BackupDb, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  const switched = await db.execute<{ wal: string }>(sql`select pg_walfile_name(pg_switch_wal()) as wal`);
  const wal = switched.rows[0]?.wal;
  if (!wal) return false;
  for (let waited = 0; waited <= ARCHIVE_WAIT_MS; waited += 2_000) {
    const status = await db.execute<{ last: string | null }>(
      sql`select last_archived_wal as last from pg_stat_archiver`,
    );
    const last = status.rows[0]?.last ?? null;
    if (last !== null && last.slice(0, 24) >= wal) return true;
    await sleep(2_000);
  }
  return false;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Waits while a base backup runs (the nightly one at 03:00 with its retries, or `npm run backup`),
 * so the test never restores and backs up on one disk at once; throws when it is still running.
 */
async function waitForBaseBackup(
  db: BackupDb,
  now: () => Date,
  sleep: (ms: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  for (let waited = 0; ; waited += BACKUP_POLL_MS) {
    const [running] = await db
      .select({ id: backupRuns.id })
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.kind, "full"),
          eq(backupRuns.status, "running"),
          gt(backupRuns.startedAt, new Date(now().getTime() - BACKUP_STALE_MS)),
        ),
      )
      .limit(1);
    if (!running) return;
    if (waited >= BACKUP_WAIT_MS)
      throw new Error("a base backup is still running; the restore test did not start");
    if (signal?.aborted) throw new Error("Run stopped while waiting for the base backup");
    await sleep(BACKUP_POLL_MS);
  }
}

/**
 * Restores the newest base backup into a scratch database and compares it with the live one.
 * Never throws for a failed check (a finding, recorded and alerted); throws only when the test
 * could not run, after recording that too.
 */
export async function runRestoreTest(db: BackupDb, options: RestoreTestOptions): Promise<RestoreTestResult> {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? realSleep;
  const context = options.context ?? systemContext("job");
  const { driver, signal } = options;
  const store = options.store ?? driver.prefix;
  const local = store === driver.prefix;
  const where = local ? driver.target : `${driver.target}:${store.replace(/^\/backups\//, "")}`;
  const startedAt = now();
  const [run] = await db
    .insert(backupRuns)
    .values({ kind: "restore_test", startedAt, location: where })
    .returning({ id: backupRuns.id });

  let backup: string | null = null;
  let live: DatabaseSnapshot | null = null;
  try {
    await waitForBaseBackup(db, now, sleep, signal);
    const list = await driver.listBaseAt(store, signal);
    backup = list.at(-1)?.name ?? null;
    if (!backup) throw new Error(`there is no base backup in ${store}`);
    // The newest backup and the history it leads to; never «the latest» number, which can be a history
    // that this backup is not part of (after a restore back in time).
    const known = await driver.timelinesAt(store, signal);
    const point = restorePoint({ store, backups: list, known, files: [] }, null);
    backup = point.backup.name;
    live = await liveSnapshot(db);
    const archived = local ? await archiveNow(db, sleep) : true;
    const { output, replayedWal } = await driver.restoreSnapshot(store, backup, SNAPSHOT_SQL, signal, {
      minFreeBytes: restoreFreeBytesNeeded(live.bytes),
      timeline: point.timeline,
    });
    const restored = parseSnapshot(output);
    const hashAt =
      restored.auditSeq === null
        ? null
        : ((
            await db.execute<{ hash: string }>(
              sql`select hash from audit_events where seq = ${restored.auditSeq}`,
            )
          ).rows[0]?.hash ?? null);
    const checks = compareRestore(live, restored, hashAt, local);
    if (!archived) {
      const recent = checks.find((c) => c.name === "recent");
      if (recent && !recent.ok) recent.detail = `${recent.detail}; the WAL archive did not catch up in time`;
    }
    const finishedAt = now();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    const failed = checks.filter((c) => !c.ok);
    const ok = failed.length === 0;
    const problems = failed.map((c) => c.detail ?? c.name);
    const location = `${where}:pg/${BASE_BACKUP_FOLDER}/${backup}`;
    await db
      .update(backupRuns)
      .set({
        status: ok ? "ok" : "failed",
        finishedAt,
        sizeBytes: restored.bytes,
        location,
        error: ok ? null : problems.join("; "),
      })
      .where(eq(backupRuns.id, run.id));
    const alert = ok
      ? null
      : await sendAlert(db, {
          kind: "restore_test_failed",
          backup,
          detail: problems.join("; "),
        });
    const minutes = Math.max(1, Math.round(durationMs / 60_000));
    const passed = checks.filter((c) => c.ok && !c.skipped).map((c) => SUMMARY[c.name]);
    await recordAuditEvent(db, context, {
      section: "reports",
      action: "restore_test",
      entityType: "backup_runs",
      entityId: run.id,
      summaryRu: ok
        ? `Проверка восстановления ${backup}: ${passed.join(", ")}; ${minutes} мин`
        : `Проверка восстановления ${backup} не пройдена: ${problems.join("; ")}`,
      diff: {
        after: {
          kind: "restore_test",
          backup,
          store: local ? "local" : store,
          checks,
          durationMs,
          replayedWal,
          rows: { live: live.tables, restored: restored.tables },
          alert,
        },
      },
      ...(ok ? {} : { result: "error" as const, errorCode: "RESTORE_TEST_FAILED" }),
    });
    return { runId: run.id, backup, ok, checks, durationMs, replayedWal, live, restored };
  } catch (error) {
    const message = errorText(error);
    await db
      .update(backupRuns)
      .set({ status: "failed", finishedAt: now(), error: message })
      .where(eq(backupRuns.id, run.id));
    const alert = await sendAlert(db, {
      kind: "restore_test_failed",
      backup,
      detail: message,
    });
    await recordAuditEvent(db, context, {
      section: "reports",
      action: "restore_test",
      entityType: "backup_runs",
      entityId: run.id,
      summaryRu: `Проверка восстановления не выполнена: ${message}`,
      diff: { after: { kind: "restore_test", backup, error: message, alert } },
      result: "error",
      errorCode: "RESTORE_TEST_FAILED",
    });
    throw error;
  }
}

/** First Sunday of the month (São Paulo), the day the monthly test runs. */
export function isFirstSunday(localDay: string): boolean {
  const date = new Date(`${localDay}T12:00:00Z`);
  return date.getUTCDay() === 0 && date.getUTCDate() <= 7;
}
