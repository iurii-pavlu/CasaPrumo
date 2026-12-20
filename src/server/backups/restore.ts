/**
 * Restoring the database on a new server (B-37b, docs/RUNBOOK_RESTORE.md): which base backup to
 * restore for a point in time, and the guard that keeps a restore from replacing a database that
 * already holds the business's data. The restore itself is `DockerComposeDriver.restoreDatabase`.
 */
import { sql } from "drizzle-orm";
import type { BackupDb, BaseBackup } from "./types";

/**
 * `--to-time` of a restore: a full date and time with its offset (`-03:00` for São Paulo) or `Z`,
 * never a bare local time, which the server would read in its own time zone. Throws otherwise.
 */
export function parseRestoreTime(text: string): Date {
  const value = text.trim();
  const at = new Date(value);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?([zZ]|[+-]\d{2}:\d{2})$/.test(value) ||
    Number.isNaN(at.getTime())
  )
    throw new Error(
      `--to-time ${text} is not a time with its offset: write it like 2026-12-20T18:30:00-03:00 (São Paulo time).`,
    );
  return at;
}

/**
 * The backup to restore: the newest one, or for a point in time the newest that finished before
 * it (its WAL then replays up to that moment). Null when there is none.
 */
export function backupForRestore(list: readonly BaseBackup[], at: Date | null): BaseBackup | null {
  const usable = at ? list.filter((b) => b.finishTime.getTime() <= at.getTime()) : [...list];
  usable.sort((a, b) => a.finishTime.getTime() - b.finishTime.getTime());
  return usable.at(-1) ?? null;
}

/**
 * People and orders in this machine's database; 0 and 0 on a new server (after `db:up` and
 * `db:migrate`, before any sign-in or seed). Tables that do not exist yet count as empty.
 */
export async function businessRows(db: BackupDb): Promise<{ users: number; orders: number }> {
  // The count runs only for a table that exists (query_to_xml is not planned ahead, a subquery is).
  const count = (table: string) =>
    sql.raw(
      `case when to_regclass('public.${table}') is null then 0 else (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.${table}', false, true, '')))[1]::text::bigint end`,
    );
  const { rows } = await db.execute<{ users: string | null; orders: string | null }>(
    sql`select ${count("users")} as users, ${count("orders")} as orders`,
  );
  return { users: Number(rows[0]?.users ?? 0), orders: Number(rows[0]?.orders ?? 0) };
}
