/**
 * Which history a restore follows (docs/adr/0013-backups-offsite.md, part 4). Every restore starts a new
 * history of the database, which PostgreSQL calls a timeline and numbers from 1; the one before it stays
 * in the backups with everything written until then. So a moment exists on the timeline that was live at
 * that moment, which is not always the latest: after going back to 18:30, the changes of 18:45 are on the
 * timeline that was left. Pure functions; `cp-restore-timelines` of the database image reads the files.
 */
import type { BaseBackup, LocalFile, StoreTimelines, Timeline } from "./types";
import { WAL_FOLDER, WALG_TEMP_FILE, walSegmentOfPath } from "./walg";

/** A PostgreSQL WAL position, e.g. `0/5000110`. */
function position(text: string): bigint {
  const match = /^([0-9A-F]{1,8})\/([0-9A-F]{1,8})$/i.exec(text);
  if (!match) throw new Error(`Not a WAL position: ${text}`);
  return (BigInt(`0x${match[1]}`) << BigInt(32)) | BigInt(`0x${match[2]}`);
}

const HISTORY_LINE = /^(\d{1,10})\s+([0-9A-F]{1,8}\/[0-9A-F]{1,8})(?:\s|$)/i;

/** What `cp-restore-timelines` printed. */
export function parseTimelines(stdout: string): StoreTimelines {
  const highest = Number(/^@@highest@@ (\d{1,9})$/m.exec(stdout)?.[1] ?? Number.NaN);
  if (!Number.isSafeInteger(highest)) throw new Error("cp-restore-timelines printed no highest timeline");
  const timelines: Timeline[] = [];
  let open: Omit<Timeline, "began"> | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    const start = /^@@timeline@@ ([0-9A-F]{8}) (\/backups\/[a-z0-9-]+)$/.exec(line);
    const system = /^@@system@@ ?(\d*)$/.exec(line);
    const began = /^@@began@@ ?(.*)$/.exec(line);
    if (start) open = { id: Number.parseInt(start[1], 16), folder: start[2], systemId: null, from: [] };
    else if (system && open) open.systemId = system[1] || null;
    else if (began && open) {
      if (open.from.length === 0) throw new Error(`The history of timeline ${open.id} names no parent`);
      const time = began[1].trim() === "" ? null : new Date(`${began[1].trim().replace(" ", "T")}Z`);
      if (time && Number.isNaN(time.getTime())) throw new Error(`Timeline ${open.id} began at no time`);
      timelines.push({ ...open, began: time });
      open = null;
    } else if (open) {
      const step = HISTORY_LINE.exec(line.trim());
      if (step) open.from.push({ timeline: Number(step[1]), until: position(step[2]) });
    }
  }
  if (open) throw new Error("cp-restore-timelines stopped half-way");
  return { timelines: timelines.sort((a, b) => a.id - b.id), highest };
}

const NUMBERED = new RegExp(`^${WAL_FOLDER}/([0-9A-F]{8})[0-9A-F.]`);

/** The timeline of a WAL or history file, by its name; null for anything else. */
function timelineOf(path: string): number | null {
  const match = WALG_TEMP_FILE.test(path) ? null : NUMBERED.exec(path);
  return match ? Number.parseInt(match[1], 16) : null;
}

/** The timeline a base backup was made on: the first 8 digits of its name. */
export const backupTimeline = (name: string): number => Number.parseInt(name.slice(5, 13), 16);

/** One file of a store or of the bucket. */
export interface SeenFile {
  path: string;
  /** When it was uploaded, for a file of the bucket. */
  uploadedAt?: Date | null;
}

export interface RestorePoint {
  backup: BaseBackup;
  /** The timeline to replay, `recovery_target_timeline`: always a number, never «the latest». */
  timeline: number;
  /** The highest number in use anywhere: the restored database takes the next one. */
  highest: number;
  /** A newer timeline that only this machine has: what was changed on it is not in this restore. */
  leftOut: number | null;
}

export interface RestoreSource {
  /** The folder to restore from, e.g. `/backups/offsite-restore`. */
  store: string;
  /** Base backups of the folder. */
  backups: readonly BaseBackup[];
  /** Histories of the folder and of the other folders of this machine, and the highest number. */
  known: StoreTimelines;
  /** Files of the folder. */
  files: readonly LocalFile[];
  /** WAL files of the same database in the offsite bucket; empty with the offsite copy off. */
  offsite?: readonly SeenFile[];
  now?: Date;
}

/** The WAL file's name when the path is one of `timeline`; names sort in the order they were written. */
function onTimeline(path: string, timeline: number): string | null {
  const segment = walSegmentOfPath(path);
  return segment && Number.parseInt(segment.slice(0, 8), 16) === timeline ? segment : null;
}

const DOWNLOAD =
  "repeat the offsite-restore step (docs/RUNBOOK_RESTORE.md, step 7): it adds what is missing, then run this again";
/** The worker copies new files every 5 minutes: a file this fresh may be from after the download. */
const FRESH_MS = 15 * 60_000;

/** When the timeline was certainly there: its first transaction, else its first backup still kept. */
function beganBy(timeline: Timeline, backups: readonly BaseBackup[]): Date | null {
  if (timeline.began) return timeline.began;
  const times = backups.filter((b) => backupTimeline(b.name) === timeline.id).map((b) => b.finishTime);
  return times.length === 0 ? null : new Date(Math.min(...times.map((t) => t.getTime())));
}

/** Whether replaying from `backup` can reach the end of `timeline`. */
function leadsTo(backup: BaseBackup, timeline: number, history: Timeline | undefined): boolean {
  const own = backupTimeline(backup.name);
  if (own === timeline) return true;
  const step = history?.from.find((s) => s.timeline === own);
  // Made on an earlier timeline: it must have ended before that one was left.
  return step !== undefined && backup.finishLsn !== undefined && BigInt(backup.finishLsn) <= step.until;
}

/**
 * The timeline and the base backup of a restore: to the end of the newest history (`at` null), or to the
 * moment `at` on the history that was live then. Throws, with what to do, when the folder cannot give that:
 * it never returns another moment than the one asked for.
 */
export function restorePoint(source: RestoreSource, at: Date | null): RestorePoint {
  const { store, backups, known, files, offsite = [], now = new Date() } = source;
  if (backups.length === 0) throw new Error("There is no base backup in the folder");
  const seen = new Set(backups.map((b) => backupTimeline(b.name)));
  for (const file of [...files, ...offsite]) {
    const id = timelineOf(file.path);
    if (id !== null) seen.add(id);
  }
  const byId = new Map(known.timelines.filter((t) => t.folder === store).map((t) => [t.id, t]));
  const highest = Math.max(1, known.highest, ...seen, ...known.timelines.map((t) => t.id));

  // Another folder of this machine may hold a newer history of the same database (a restore after the
  // download) or one of another database (practice on a PC): only the first counts.
  const systemId = backups.at(-1)?.systemId;
  const histories = known.timelines.filter(
    (t) => t.folder === store || (systemId !== undefined && t.systemId === systemId),
  );

  // Newest first: the first one that had begun by then was the live one.
  let timeline = 1;
  let leftOut: number | null = null;
  for (const candidate of histories.sort((a, b) => b.id - a.id)) {
    const here = candidate.folder === store;
    if (at) {
      if (candidate.began && candidate.began > at) continue;
      const by = beganBy(candidate, backups);
      if (!by || by > at)
        throw new Error(
          `It cannot be told whether ${at.toISOString()} was before or after the restore that started timeline ${candidate.id}: the first files of that timeline are not kept any more. Choose a later moment, or leave --to-time out.`,
        );
      if (!here && !seen.has(candidate.id))
        throw new Error(
          `${at.toISOString()} is on timeline ${candidate.id}, whose changes are only in ${candidate.folder} on this machine and not in the offsite copy: run the offsite step (npm run backup -- offsite, sh deploy/backup.sh offsite), then ${DOWNLOAD}.`,
        );
    } else if (!here && !seen.has(candidate.id)) {
      leftOut ??= candidate.id;
      continue;
    }
    timeline = candidate.id;
    break;
  }
  // Newer histories that nothing here tells about, and the one to follow when it is not in the folder.
  const missing = [...seen].filter((id) => id > timeline && !histories.some((t) => t.id === id));
  if (timeline !== 1 && !byId.has(timeline)) missing.push(timeline);
  if (missing.length > 0)
    throw new Error(
      `The database was restored after this folder was downloaded (timeline ${Math.max(...missing)} is not in it), so the folder does not hold what you asked for: ${DOWNLOAD}.`,
    );

  if (!at) {
    // To the newest change: the folder must not be behind the bucket on that timeline.
    const last = files.reduce((max, f) => {
      const segment = onTimeline(f.path, timeline);
      return segment !== null && segment > max ? segment : max;
    }, "");
    const newer = offsite.some((f) => {
      const segment = onTimeline(f.path, timeline);
      const fresh = f.uploadedAt && now.getTime() - f.uploadedAt.getTime() < FRESH_MS;
      return segment !== null && segment > last && !fresh;
    });
    if (newer) throw new Error(`The offsite copy holds newer changes than this folder: ${DOWNLOAD}.`);
  }

  const usable = backups
    .filter((b) => (at === null || b.finishTime <= at) && leadsTo(b, timeline, byId.get(timeline)))
    .sort((a, b) => a.finishTime.getTime() - b.finishTime.getTime());
  const backup = usable.at(-1);
  if (!backup)
    throw new Error(
      at
        ? `No base backup in the folder finished before ${at.toISOString()} on the history that was live then (timeline ${timeline}).`
        : `No base backup in the folder leads to the newest history (timeline ${timeline}).`,
    );
  return { backup, timeline, highest, leftOut };
}
