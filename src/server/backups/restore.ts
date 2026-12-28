/**
 * Restoring the database on a new server (B-37b, docs/RUNBOOK_RESTORE.md): the moment
 * asked for, and the guard that keeps a restore from replacing a database that
 * already holds the business's data. The restore itself is `DockerComposeDriver.restoreDatabase`.
 */
import { sql } from "drizzle-orm";
import { errorText } from "@/server/jobs/runner";
import { readOffsiteSettings, type OffsiteSettings } from "./config";
import { AGE_SUFFIX, OFFSITE_PG } from "./offsite";
import { S3OffsiteStore, type OffsiteStore } from "./offsite-store";
import { restorePoint, type RestorePoint, type SeenFile } from "./timelines";
import type { BackupDb, OffsiteDriver, RestoreTestDriver } from "./types";
import { WAL_FOLDER } from "./walg";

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

export interface FindRestorePointOptions {
  env?: Record<string, string | undefined>;
  /** Tests pass an in-memory bucket; by default the bucket of the BACKUP_S3_* variables. */
  offsite?: (settings: OffsiteSettings) => OffsiteStore;
  now?: Date;
  signal?: AbortSignal;
}

/**
 * Reads what `restorePoint` decides on: the folder's backups, files and histories, those of the other
 * folders of this machine, and, with the offsite copy on, which WAL of the same database the bucket
 * holds, so that a folder downloaded too early is noticed. Reads only. Throws when it cannot be sure.
 */
export async function findRestorePoint(
  driver: Pick<RestoreTestDriver, "listBaseAt" | "timelinesAt"> & Pick<OffsiteDriver, "listFiles">,
  store: string,
  at: Date | null,
  { env, offsite, now, signal }: FindRestorePointOptions = {},
): Promise<RestorePoint> {
  const backups = await driver.listBaseAt(store, signal);
  if (backups.length === 0)
    throw new Error(
      `There is no base backup in ${store}: run the offsite-restore step first (docs/RUNBOOK_RESTORE.md).`,
    );
  const [known, files] = await Promise.all([
    driver.timelinesAt(store, signal),
    driver.listFiles(store, signal),
  ]);
  const settings = readOffsiteSettings(env, { forRestore: true });
  const systemId = backups.at(-1)?.systemId;
  let copied: SeenFile[] = [];
  if (settings && systemId !== undefined) {
    const bucket = (offsite ?? ((s) => new S3OffsiteStore(s)))(settings);
    const root = `${OFFSITE_PG}/${systemId}/`;
    try {
      const keys = await bucket.list(`${root}${WAL_FOLDER}/`, signal);
      const times = await bucket.uploadedAt(`${root}${WAL_FOLDER}/`, signal);
      copied = [...keys.keys()]
        .filter((key) => key.endsWith(AGE_SUFFIX))
        .map((key) => ({
          path: key.slice(root.length, -AGE_SUFFIX.length),
          uploadedAt: times.get(key) ?? null,
        }));
    } catch (error) {
      throw new Error(
        `The offsite bucket does not answer, so it cannot be told whether ${store} is up to date (${errorText(error)}). Check BACKUP_S3_* in the .env file and the connection, then try again.`,
      );
    }
  }
  return restorePoint({ store, backups, known, files, offsite: copied, now }, at);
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
