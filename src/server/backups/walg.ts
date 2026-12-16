/**
 * Reading what WAL-G prints (B-36a). Pure functions, unit-tested; the driver runs the commands.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { BackupUserData, BaseBackup } from "./types";

/** WAL-G's base backup names (`base_<WAL file>`, `_D_<WAL file>` for a delta backup). */
export const BASE_BACKUP_NAME = /^base_[0-9A-F]{24}(_D_[0-9A-F]{24})?$/;

/** Where WAL-G keeps base backups and WAL under its prefix (`WALG_FILE_PREFIX`). */
export const BASE_BACKUP_FOLDER = "basebackups_005";
export const WAL_FOLDER = "wal_005";

const userDataSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  runId: z.uuid(),
  source: z.enum(["schedule", "manual"]),
});

const listSchema = z.array(
  z.object({
    backup_name: z.string().regex(BASE_BACKUP_NAME),
    start_time: z.string(),
    finish_time: z.string(),
    compressed_size: z.number().int().nonnegative(),
    uncompressed_size: z.number().int().nonnegative(),
    user_data: z.unknown().optional(),
  }),
);

function date(text: string, field: string): Date {
  const value = new Date(text);
  if (Number.isNaN(value.getTime())) throw new Error(`wal-g backup-list: ${field} "${text}" is not a date`);
  return value;
}

/** `wal-g backup-list --json --detail` output → backups, oldest first. Empty output = none yet. */
export function parseBackupList(stdout: string): BaseBackup[] {
  const text = stdout.trim();
  // With no backup WAL-G prints nothing (or `null`) instead of `[]`.
  if (text === "" || text === "null") return [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("wal-g backup-list did not print JSON");
  }
  const parsed = listSchema.safeParse(json);
  if (!parsed.success)
    throw new Error(`wal-g backup-list printed an unexpected list: ${parsed.error.message}`);
  return parsed.data
    .map((row) => {
      const userData = userDataSchema.safeParse(row.user_data);
      return {
        name: row.backup_name,
        startTime: date(row.start_time, "start_time"),
        finishTime: date(row.finish_time, "finish_time"),
        compressedSize: row.compressed_size,
        uncompressedSize: row.uncompressed_size,
        userData: userData.success ? userData.data : null,
      };
    })
    .sort((a, b) => a.finishTime.getTime() - b.finishTime.getTime());
}

/** The argument of `--add-user-data`: compact JSON of known fields only. */
export function userDataArgument(data: BackupUserData): string {
  const checked = userDataSchema.parse(data);
  return JSON.stringify({ day: checked.day, runId: checked.runId, source: checked.source });
}

const SHA_LINE = /^([0-9a-f]{64}) {2}(\S.*)$/;

/**
 * One sha256 for a whole base backup: the `sha256sum` lines of its files, each path made relative
 * to the backups folder, sorted, joined with "\n" and hashed. The same files always give the same
 * value, whatever order `find` lists them in; B-36b's `backup_verify` recomputes it.
 */
export function manifestChecksum(lines: readonly string[], root: string): string {
  const prefix = root.endsWith("/") ? root : `${root}/`;
  const entries = lines
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const match = SHA_LINE.exec(line);
      if (!match) throw new Error("sha256sum printed a line it should not");
      const path = match[2].startsWith(prefix) ? match[2].slice(prefix.length) : match[2];
      return `${match[1]}  ${path}`;
    })
    .sort();
  if (entries.length === 0) throw new Error("the backup has no files");
  return createHash("sha256").update(entries.join("\n")).digest("hex");
}

/**
 * A file of WAL-G's store that the offsite copy handles: under `basebackups_005/` or `wal_005/`,
 * plain names only (no `.` or `..` parts, no spaces), so a path read from the bucket can never
 * point outside the folder it is restored into.
 */
export function isBackupFilePath(path: string): boolean {
  if (!/^(basebackups_005|wal_005)(\/[A-Za-z0-9._-]+)+$/.test(path)) return false;
  return path.split("/").every((part) => part !== "." && part !== "..");
}

/** WAL-G writes `<name>.tmp.<UTC time>-<random>` first and renames it when complete. */
export const WALG_TEMP_FILE = /\.tmp\.\d{8}T\d{6}Z-[0-9a-f]+$/;
