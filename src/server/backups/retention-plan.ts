/**
 * Which backups and WAL files retention keeps (B-36b part 2b, docs/BACKEND.md §9: 7 daily,
 * 4 weekly, 12 monthly). Pure functions, unit-tested; `retention.ts` reads the stores and deletes.
 *
 * Kept: the newest base backup of each of the 7 most recent days that have one, of each of the
 * 4 most recent ISO weeks and of each of the 12 most recent months (São Paulo calendar), plus
 * any backup the caller protects and any backup whose time is unknown. WAL: every file from the
 * first WAL file of the oldest daily backup kept (point-in-time recovery over the last 7 days),
 * plus, for each older kept backup, the WAL files it needs to be restored on its own. A restore
 * starts a new timeline and leaves the old one's files behind; they follow the same rule, by their
 * position (see `planRetention`), or a client erased at their request would stay in them (LGPD). A backup
 * whose sentinel is in the store but not in the list given is kept as one of unknown time. Files the
 * plan does not recognise (`.history`, temporary files, an unfinished backup) are never deleted.
 */
import { localDay } from "./config";
import { BASE_BACKUP_FOLDER, BASE_BACKUP_NAME, walSegmentAt, walSegmentOfPath, WALG_TEMP_FILE } from "./walg";

export const RETENTION = { daily: 7, weekly: 4, monthly: 12 } as const;
export type RetentionCounts = { daily: number; weekly: number; monthly: number };

/** A base backup as retention sees it. */
export interface RetentionBackup {
  name: string;
  /** When it finished; null when unknown (then it is always kept). */
  finishTime: Date | null;
  /** WAL position where it ended, when known. */
  finishLsn?: number;
}

/** ISO 8601 week of a `YYYY-MM-DD` day, e.g. `2026-W51`. */
export function isoWeek(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const weekday = date.getUTCDay() || 7;
  // The Thursday of the same week decides the ISO year.
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const year = date.getUTCFullYear();
  const week = Math.ceil(((date.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** The newest backup of each of the `count` most recent periods (`period` maps a day to its key). */
function newestPerPeriod(
  newestFirst: readonly { name: string; day: string }[],
  period: (day: string) => string,
  count: number,
): string[] {
  const seen = new Set<string>();
  const picked: string[] = [];
  for (const backup of newestFirst) {
    const key = period(backup.day);
    if (seen.has(key)) continue;
    if (seen.size === count) break;
    seen.add(key);
    picked.push(backup.name);
  }
  return picked;
}

export interface KeptBackups {
  /** Every backup kept, by name. */
  keep: Set<string>;
  /** Kept as one of the daily backups (the oldest of these starts the WAL kept in full). */
  daily: string[];
}

/** The backups to keep among `backups`. */
export function selectKept(
  backups: readonly RetentionBackup[],
  timeZone: string,
  protect: ReadonlySet<string> = new Set(),
  counts: RetentionCounts = RETENTION,
): KeptBackups {
  const dated = backups
    .filter((b): b is RetentionBackup & { finishTime: Date } => b.finishTime !== null)
    .map((b) => ({ name: b.name, at: b.finishTime.getTime(), day: localDay(b.finishTime, timeZone) }))
    .sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1));
  const daily = newestPerPeriod(dated, (day) => day, counts.daily);
  const keep = new Set<string>([
    ...daily,
    ...newestPerPeriod(dated, isoWeek, counts.weekly),
    ...newestPerPeriod(dated, (day) => day.slice(0, 7), counts.monthly),
    ...backups.filter((b) => b.finishTime === null).map((b) => b.name),
    ...backups.filter((b) => protect.has(b.name)).map((b) => b.name),
  ]);
  return { keep, daily };
}

/** First WAL file of a backup (from its name). */
const firstSegment = (name: string) => name.slice("base_".length, "base_".length + 24);

/** Where a WAL file is in the history, without its timeline. */
const position = (segment: string) => segment.slice(8, 24);

const SENTINEL = /^basebackups_005\/(base_[0-9A-F]{24}(?:_D_[0-9A-F]{24})?)_backup_stop_sentinel\.json$/;
const BACKUP_FILE = /^basebackups_005\/(base_[0-9A-F]{24}(?:_D_[0-9A-F]{24})?)\//;

export interface RetentionPlan {
  keep: string[];
  /** Backups deleted, oldest first. */
  drop: string[];
  /** Paths to delete, in order: sentinels first (the backup stops being listed), then its files, then WAL. */
  delete: string[];
  /** WAL files deleted (counted in `delete`). */
  walDeleted: number;
  /** Why no WAL file is deleted this time, or null. */
  walSkipped: string | null;
}

/**
 * What to delete from one store, given its files (paths relative to the store, as WAL-G lays
 * them out) and the backups it holds. `protect` names backups that must stay whatever their age.
 */
export function planRetention(
  files: readonly string[],
  listedBackups: readonly RetentionBackup[],
  timeZone: string,
  protect: ReadonlySet<string> = new Set(),
  counts: RetentionCounts = RETENTION,
): RetentionPlan {
  // A sentinel the list does not name (WAL-G could not read it, or the list came from another
  // source) is still a backup: keep it, and the WAL it needs, as one of unknown time.
  const listed = new Set(listedBackups.map((b) => b.name));
  const backups: RetentionBackup[] = [
    ...listedBackups,
    ...backupsInFiles(files)
      .filter((name) => !listed.has(name))
      .map((name): RetentionBackup => ({ name, finishTime: null })),
  ];
  for (const b of backups) {
    if (!BASE_BACKUP_NAME.test(b.name)) throw new Error(`Not a base backup name: ${b.name}`);
    // Delta backups depend on older ones; we never make them, so their presence means someone
    // else changed the setup: keep everything rather than guess.
    if (b.name.includes("_D_"))
      throw new Error(`${b.name} is a delta backup: retention does not handle them`);
  }
  const { keep, daily } = selectKept(backups, timeZone, protect, counts);
  const byName = [...backups].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const drop = byName.filter((b) => !keep.has(b.name)).map((b) => b.name);
  const dropped = new Set(drop);

  const sentinels: string[] = [];
  const backupFiles: string[] = [];
  for (const path of files) {
    if (WALG_TEMP_FILE.test(path)) continue;
    const sentinel = SENTINEL.exec(path)?.[1];
    if (sentinel && dropped.has(sentinel)) sentinels.push(path);
    const owner = BACKUP_FILE.exec(path)?.[1];
    if (owner && dropped.has(owner)) backupFiles.push(path);
  }

  // WAL, on every timeline. A WAL file's name is its timeline (8 characters) and its position (16).
  // Positions only grow along a history, also where a restore forks it, so nothing before the lowest
  // start of the daily backups kept is needed to restore any of them, to any later moment. An older
  // kept backup was made on one timeline, and its own files are on that one.
  let walSkipped: string | null = null;
  const wal: string[] = [];
  const dailyFrom = daily
    .map((name) => position(firstSegment(name)))
    .sort()
    .at(0);
  if (!dailyFrom) walSkipped = "no dated backup: WAL kept as it is";
  else {
    // Older kept backups keep the WAL from their first file to the one holding their finish
    // position; without it, up to the first WAL file of the next backup (backups never overlap).
    const ranges = byName
      .map((b, i) => ({ b, next: byName[i + 1] }))
      .filter(({ b }) => keep.has(b.name) && position(firstSegment(b.name)) < dailyFrom)
      .map(({ b, next }) => {
        const first = firstSegment(b.name);
        const timeline = first.slice(0, 8);
        const last =
          b.finishLsn !== undefined
            ? walSegmentAt(timeline, b.finishLsn)
            : next && firstSegment(next.name).startsWith(timeline)
              ? firstSegment(next.name)
              : `${timeline}${"F".repeat(16)}`;
        return { first, last: last < first ? first : last };
      });
    for (const path of files) {
      if (WALG_TEMP_FILE.test(path)) continue;
      const segment = walSegmentOfPath(path);
      if (!segment || position(segment) >= dailyFrom) continue;
      if (ranges.some((r) => segment >= r.first && segment <= r.last)) continue;
      wal.push(path);
    }
  }

  const sort = (list: string[]) => list.sort();
  return {
    keep: byName.filter((b) => keep.has(b.name)).map((b) => b.name),
    drop,
    delete: [...sort(sentinels), ...sort(backupFiles), ...sort(wal)],
    walDeleted: wal.length,
    walSkipped,
  };
}

/** Backups present in a store: the names of its sentinels. */
export function backupsInFiles(files: readonly string[]): string[] {
  return files
    .map((path) => SENTINEL.exec(path)?.[1])
    .filter((name): name is string => !!name)
    .sort();
}

/** The folder of a base backup in WAL-G's store (for `rmdir` once its files are gone). */
export const backupFolder = (name: string) => `${BASE_BACKUP_FOLDER}/${name}`;
