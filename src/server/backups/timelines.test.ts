import { describe, expect, it } from "vitest";
import { parseTimelines, restorePoint, type RestoreSource } from "./timelines";
import type { BaseBackup, Timeline } from "./types";

const STORE = "/backups/offsite-restore";
const SYSTEM = "7719632750200889379";
const day = (time: string) => new Date(`2026-12-28T${time}:00Z`);

const backup = (name: string, finished: Date, finishLsn: number): BaseBackup => ({
  name,
  startTime: new Date(finished.getTime() - 60_000),
  finishTime: finished,
  compressedSize: 1,
  uncompressedSize: 1,
  finishLsn,
  systemId: SYSTEM,
  userData: null,
});

const wal = (timeline: number, segment: number) => ({
  path: `wal_005/${hex(timeline)}00000000${hex(segment)}.lz4`,
  size: 1,
});
const hex = (n: number) => n.toString(16).toUpperCase().padStart(8, "0");
const history = (timeline: number) => ({ path: `wal_005/${hex(timeline)}.history.lz4`, size: 1 });

const line = (
  id: number,
  began: Date | null,
  from: [number, number][],
  folder = STORE,
  systemId: string | null = SYSTEM,
): Timeline => ({
  id,
  folder,
  systemId,
  began,
  from: from.map(([timeline, until]) => ({ timeline, until: BigInt(until) })),
});

/** Made at 06:00 on the first history; the next night's on the third. */
const night = backup("base_000000010000000000000003", day("06:00"), 0x3000100);

describe("the histories of a folder of backups", () => {
  it("reads what cp-restore-timelines prints", () => {
    const out = [
      "@@highest@@ 4",
      "@@timeline@@ 00000003 /backups/offsite-restore",
      "1\t0/5000110\tno recovery target specified",
      "",
      "2\t1A/7000000\tbefore 2026-12-28 18:30:00+00",
      "",
      `@@system@@ ${SYSTEM}`,
      "@@began@@ 2026-12-28 21:40:11.123456",
      "@@timeline@@ 00000002 /backups/pg",
      "1\t0/5000110\tno recovery target specified",
      "",
      "@@system@@ ",
      "@@began@@ ",
      "",
    ].join("\n");
    expect(parseTimelines(out)).toEqual({
      highest: 4,
      timelines: [
        line(2, null, [[1, 0x5000110]], "/backups/pg", null),
        line(3, new Date("2026-12-28T21:40:11.123Z"), [
          [1, 0x5000110],
          [2, 0x1a07000000],
        ]),
      ],
    });
    expect(parseTimelines("@@highest@@ 1\n")).toEqual({ highest: 1, timelines: [] });
  });

  it("refuses output that is cut or empty", () => {
    expect(() => parseTimelines("")).toThrow(/highest/);
    expect(() => parseTimelines("@@highest@@ 2\n@@timeline@@ 00000002 /backups/pg\n1\t0/5\tx")).toThrow(
      /half-way/,
    );
    expect(() =>
      parseTimelines("@@highest@@ 2\n@@timeline@@ 00000002 /backups/pg\n@@system@@ \n@@began@@ "),
    ).toThrow(/names no parent/);
  });
});

describe("which history and backup a restore uses", () => {
  // Restored at 19:00 back to 18:30, worked on, then restored again at 21:00 back to 20:00.
  const second = line(2, day("19:00"), [[1, 0x5000000]]);
  const third = line(3, day("21:00"), [
    [1, 0x5000000],
    [2, 0x7000000],
  ]);
  const source = (change: Partial<RestoreSource> = {}): RestoreSource => ({
    store: STORE,
    backups: [night],
    known: { timelines: [second, third], highest: 3 },
    files: [wal(1, 3), wal(1, 6), history(2), wal(2, 5), wal(2, 8), history(3), wal(3, 7), wal(3, 9)],
    now: day("22:00"),
    ...change,
  });

  it("goes to the end of the newest history without a time", () => {
    expect(restorePoint(source(), null)).toEqual({ backup: night, timeline: 3, highest: 3, leftOut: null });
    const first = source({ known: { timelines: [], highest: 1 }, files: [wal(1, 3)] });
    expect(restorePoint(first, null)).toMatchObject({ timeline: 1, highest: 1 });
  });

  it("follows the history that was live at the moment, also one that was left since", () => {
    // 18:45 was undone by the first restore: it is on the first history only.
    expect(restorePoint(source(), day("18:45")).timeline).toBe(1);
    expect(restorePoint(source(), day("20:30")).timeline).toBe(2);
    expect(restorePoint(source(), day("21:30")).timeline).toBe(3);
    for (const at of ["18:45", "20:30", "21:30"]) expect(restorePoint(source(), day(at)).highest).toBe(3);
  });

  it("takes the newest backup that leads there, never one of a history that was left", () => {
    // Made at 18:50 on the first history, after the position where the second one left it.
    const undone = backup("base_000000010000000000000006", day("18:50"), 0x6000100);
    const later = backup("base_000000030000000000000008", day("21:20"), 0x8000100);
    const all = source({ backups: [night, undone, later] });
    expect(restorePoint(all, null).backup).toBe(later);
    expect(restorePoint(all, day("21:10")).backup).toBe(night);
    expect(restorePoint(all, day("20:30")).backup).toBe(night);
    expect(restorePoint(all, day("18:55")).backup).toBe(undone);
    expect(() => restorePoint(all, day("05:00"))).toThrow(/finished before 2026-12-28T05:00/);
    const unknown = { ...undone, finishLsn: undefined };
    expect(() => restorePoint(source({ backups: [unknown] }), null)).toThrow(/leads to the newest history/);
  });

  it("refuses a folder that is older than a restore, and says to download again", () => {
    const stale = source({
      known: { timelines: [], highest: 1 },
      files: [wal(1, 3), wal(1, 6)],
      offsite: [wal(1, 3), wal(1, 6), history(2)],
    });
    expect(() => restorePoint(stale, null)).toThrow(/timeline 2 is not in it.*step 7/);
    expect(() => restorePoint(stale, day("18:45"))).toThrow(/timeline 2 is not in it.*step 7/);
  });

  it("knows from this machine's own archive that the moment is older than the restore", () => {
    const own = { ...second, folder: "/backups/pg" };
    const stale = source({
      known: { timelines: [own], highest: 2 },
      files: [wal(1, 3), wal(1, 6)],
      offsite: [wal(1, 6), history(2), wal(2, 5)],
    });
    expect(restorePoint(stale, day("18:45"))).toMatchObject({ timeline: 1, highest: 2 });
    expect(() => restorePoint(stale, day("20:30"))).toThrow(/timeline 2 is not in it/);
    expect(() => restorePoint(stale, null)).toThrow(/timeline 2 is not in it/);
  });

  it("names a history that never reached the bucket: left out of «the newest», refused for its moments", () => {
    const own = { ...second, folder: "/backups/pg" };
    const here = source({
      known: { timelines: [own], highest: 2 },
      files: [wal(1, 3)],
      offsite: [wal(1, 3)],
    });
    expect(restorePoint(here, null)).toEqual({ backup: night, timeline: 1, highest: 2, leftOut: 2 });
    expect(() => restorePoint(here, day("20:30"))).toThrow(/only in \/backups\/pg.*offsite step/);
    // Another database's archive (practice on a PC) says nothing, but its number is not used again.
    const other = { ...own, systemId: "1111" };
    const pc = source({ known: { timelines: [other], highest: 2 }, files: [wal(1, 3)] });
    expect(restorePoint(pc, day("20:30"))).toMatchObject({ timeline: 1, highest: 2, leftOut: null });
  });

  it("without a time refuses a folder behind the bucket, except for the last minutes", () => {
    const behind = (uploaded: string) =>
      source({ offsite: [{ ...wal(3, 10), uploadedAt: day(uploaded) }, wal(1, 9)] });
    expect(() => restorePoint(behind("21:30"), null)).toThrow(/newer changes than this folder.*step 7/);
    expect(restorePoint(behind("21:55"), null).timeline).toBe(3);
    // With a time PostgreSQL itself stops when the changes end before it.
    expect(restorePoint(behind("21:30"), day("21:10")).timeline).toBe(3);
  });

  it("uses the first backup of a history whose first files expired, and refuses when that is not enough", () => {
    const old = line(3, null, [
      [1, 0x5000000],
      [2, 0x7000000],
    ]);
    const later = backup("base_000000030000000000000008", day("21:20"), 0x8000100);
    const expired = source({ backups: [night, later], known: { timelines: [second, old], highest: 3 } });
    expect(restorePoint(expired, day("21:30"))).toMatchObject({ backup: later, timeline: 3 });
    expect(() => restorePoint(expired, day("21:10"))).toThrow(/cannot be told/);
  });

  it("does not take WAL-G's unfinished files for a history", () => {
    const files = [wal(1, 3), { path: `${history(5).path}.tmp.20261216T021737Z-0a1b2c3d`, size: 1 }];
    expect(restorePoint(source({ known: { timelines: [], highest: 1 }, files }), null).highest).toBe(1);
  });
});
