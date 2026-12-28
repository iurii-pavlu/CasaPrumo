import { describe, expect, it } from "vitest";
import { alertText } from "./alerts";
import { backupsInFiles, isoWeek, planRetention, selectKept, type RetentionBackup } from "./retention-plan";

const TZ = "America/Sao_Paulo";
const hex = (n: number) => n.toString(16).toUpperCase().padStart(8, "0");
/** The n-th WAL file on a timeline (256 segments of 16 MB per log file). */
const seg = (n: number, timeline = 1) => `${hex(timeline)}${hex(Math.floor(n / 256))}${hex(n % 256)}`;

/** One nightly backup per day, 03:00 São Paulo (06:00 UTC), from `first` for `days` days; backup i starts at segment 10*i+1. */
function nightly(first: string, days: number): RetentionBackup[] {
  const start = Date.parse(`${first}T06:00:00Z`);
  return Array.from({ length: days }, (_, i) => ({
    name: `base_${seg(10 * i + 1)}`,
    finishTime: new Date(start + i * 86_400_000),
    finishLsn: (10 * i + 2) * 2 ** 24 + 100, // ends in segment 10*i+2
  }));
}

function storeFiles(backups: readonly RetentionBackup[], lastSegment: number): string[] {
  const files: string[] = [];
  for (const b of backups)
    files.push(
      `basebackups_005/${b.name}_backup_stop_sentinel.json`,
      `basebackups_005/${b.name}/metadata.json`,
      `basebackups_005/${b.name}/tar_partitions/part_1.tar.lz4`,
    );
  for (let n = 1; n <= lastSegment; n += 1) files.push(`wal_005/${seg(n)}.lz4`);
  return files;
}

describe("retention 7 daily / 4 weekly / 12 monthly", () => {
  it("knows ISO weeks across a year end", () => {
    expect(isoWeek("2026-12-16")).toBe("2026-W51");
    expect(isoWeek("2026-12-28")).toBe("2026-W53");
    expect(isoWeek("2027-01-03")).toBe("2026-W53");
    expect(isoWeek("2027-01-04")).toBe("2027-W01");
    expect(isoWeek("2024-12-30")).toBe("2025-W01");
  });

  it("keeps everything while there are fewer than 7 days", () => {
    const backups = nightly("2026-12-10", 5);
    const plan = planRetention(storeFiles(backups, 45), backups, TZ);
    expect(plan.drop).toEqual([]);
    expect(plan.delete).toEqual([]);
  });

  it("keeps 7 daily, 4 weekly and 12 monthly out of 400 nightly backups", () => {
    const backups = nightly("2025-11-12", 400); // the last one is 2026-12-16
    const { keep, daily } = selectKept(backups, TZ);
    expect(daily).toHaveLength(7);
    // 7 days (Dec 10-16), the newest of weeks W51 (Dec 16), W50 (Dec 13), W49 (Dec 6), W48 (Nov 29),
    // and of 12 months Jan-Dec 2026 (the newest of December is already daily).
    const kept = backups.filter((b) => keep.has(b.name)).map((b) => b.finishTime!.toISOString().slice(0, 10));
    expect(kept).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
      "2026-06-30",
      "2026-07-31",
      "2026-08-31",
      "2026-09-30",
      "2026-10-31",
      "2026-11-29",
      "2026-11-30",
      "2026-12-06",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
    ]);
  });

  it("deletes dropped backups sentinel first, keeps 7 days of WAL and each older kept backup's own WAL", () => {
    const backups = nightly("2026-10-01", 77); // Oct 1 .. Dec 16
    const files = storeFiles(backups, 77 * 10 + 5);
    const plan = planRetention(files, backups, TZ);
    const kept = new Set(plan.keep);
    // Sentinels go before any other file.
    const firstOther = plan.delete.findIndex((p) => !p.endsWith("_backup_stop_sentinel.json"));
    expect(plan.delete.slice(0, firstOther).every((p) => p.endsWith("_backup_stop_sentinel.json"))).toBe(
      true,
    );
    expect(plan.delete.slice(firstOther).some((p) => p.endsWith("_backup_stop_sentinel.json"))).toBe(false);
    for (const name of plan.drop) {
      expect(kept.has(name)).toBe(false);
      expect(plan.delete).toContain(`basebackups_005/${name}_backup_stop_sentinel.json`);
      expect(plan.delete).toContain(`basebackups_005/${name}/tar_partitions/part_1.tar.lz4`);
    }
    for (const name of plan.keep) expect(plan.delete.some((p) => p.includes(name))).toBe(false);
    // WAL from the oldest daily backup (Dec 10, index 70, segment 701) is all kept.
    const deletedWal = plan.delete.filter((p) => p.startsWith("wal_005/"));
    expect(deletedWal.some((p) => p >= `wal_005/${seg(701)}`)).toBe(false);
    expect(plan.walDeleted).toBe(deletedWal.length);
    // An older kept backup keeps its first and last WAL file (from finish_lsn), loses the rest.
    const older = backups.filter((b, i) => kept.has(b.name) && i < 70);
    expect(older.length).toBeGreaterThan(0);
    for (const b of older) {
      const n = parseInt(b.name.slice(-16, -8), 16) * 256 + parseInt(b.name.slice(-8), 16);
      expect(deletedWal).not.toContain(`wal_005/${seg(n)}.lz4`);
      expect(deletedWal).not.toContain(`wal_005/${seg(n + 1)}.lz4`);
      expect(deletedWal).toContain(`wal_005/${seg(n + 2)}.lz4`);
    }
    expect(plan.walSkipped).toBeNull();
  });

  it("without finish_lsn keeps an older backup's WAL up to the next backup's first file", () => {
    const backups = nightly("2026-10-01", 77).map(({ name, finishTime }) => ({ name, finishTime }));
    const plan = planRetention(storeFiles(backups, 775), backups, TZ);
    const kept = new Set(plan.keep);
    const deleted = new Set(plan.delete);
    backups.forEach((b, i) => {
      if (!kept.has(b.name) || i >= 70) return;
      for (let n = 10 * i + 1; n <= 10 * i + 11; n += 1)
        expect(deleted.has(`wal_005/${seg(n)}.lz4`)).toBe(false);
    });
  });

  it("always keeps protected backups and backups of unknown time", () => {
    const backups: RetentionBackup[] = [
      { name: `base_${seg(1)}`, finishTime: null },
      ...nightly("2026-12-01", 16).map((b) => ({ ...b, name: b.name.replace(seg(1), seg(2)) })),
    ];
    const protect = new Set([backups[3].name]);
    const plan = planRetention(storeFiles(backups, 0), backups, TZ, protect);
    expect(plan.keep).toContain(`base_${seg(1)}`);
    expect(plan.keep).toContain(backups[3].name);
  });

  it("keeps a backup whose sentinel is in the store but missing from the list, with its WAL", () => {
    const backups = nightly("2026-10-01", 77);
    const files = storeFiles(backups, 775);
    // WAL-G lists only the last 7 nightly backups (it could not read the older sentinels).
    const plan = planRetention(files, backups.slice(70), TZ);
    expect(plan.drop).toEqual([]);
    expect(plan.keep).toHaveLength(77);
    // Nothing of a backup and none of the WAL from its first file to the next backup's is deleted.
    expect(plan.delete.filter((p) => p.startsWith("basebackups_005/"))).toEqual([]);
    for (let n = 1; n <= 701; n += 1) expect(plan.delete).not.toContain(`wal_005/${seg(n)}.lz4`);
  });

  it("keeps the newest of several backups on one day and drops the others outside the window", () => {
    const day = (iso: string, n: number): RetentionBackup => ({
      name: `base_${seg(n)}`,
      finishTime: new Date(iso),
    });
    const backups = [day("2026-12-16T06:00:00Z", 10), day("2026-12-16T15:00:00Z", 20)];
    const plan = planRetention(storeFiles(backups, 0), backups, TZ);
    expect(plan.keep).toEqual([`base_${seg(20)}`]);
    expect(plan.drop).toEqual([`base_${seg(10)}`]);
  });

  it("never deletes unknown files, temporary files or history files", () => {
    const backups = nightly("2026-10-01", 30);
    const files = [
      ...storeFiles(backups, 305),
      "wal_005/00000001.history.lz4",
      `wal_005/${seg(3)}.lz4.tmp.20261216T060000Z-abcdef`,
      "basebackups_005/notes.txt",
      `basebackups_005/base_${seg(4)}/half-made.tar.lz4`, // a backup without a sentinel
    ];
    const plan = planRetention(files, backups, TZ);
    for (const path of files.slice(-4)) expect(plan.delete).not.toContain(path);
  });

  it("after a restore, deletes the old timeline's WAL by the same rule", () => {
    // Oct 1 .. Nov 9 on timeline 1; a restore goes back to file 355 and goes on, on timeline 2.
    const before = nightly("2026-10-01", 40);
    const after = nightly("2026-11-10", 37).map((b, i) => ({
      name: `base_${seg(361 + 10 * i, 2)}`,
      finishTime: b.finishTime,
      finishLsn: before[0]!.finishLsn! + (360 + 10 * i) * 2 ** 24,
    }));
    const wal2 = Array.from({ length: 380 }, (_, i) => `wal_005/${seg(355 + i, 2)}.lz4`);
    const files = [
      ...storeFiles(before, 405),
      ...storeFiles(after, 0),
      ...wal2,
      "wal_005/00000002.history.lz4",
    ];
    const all = [...before, ...after];
    const plan = planRetention(files, all, TZ);
    const kept = new Set(files.filter((f) => !plan.delete.includes(f)));
    expect(plan.walSkipped).toBeNull();
    expect(kept).toContain("wal_005/00000002.history.lz4");
    // The last 7 days (from Dec 10, file 661 of timeline 2) are whole.
    for (let n = 661; n < 735; n += 1) expect(kept).toContain(`wal_005/${seg(n, 2)}.lz4`);
    // Of what is older, on both timelines, each kept backup has its own files and nothing else is left.
    const own = all
      .filter(
        (b) =>
          plan.keep.includes(b.name) &&
          Number.parseInt(b.name.slice(-8), 16) + 256 * Number.parseInt(b.name.slice(-16, -8), 16) < 661,
      )
      .flatMap((b) => {
        const timeline = Number(b.name.slice(5, 13));
        const n = 256 * Number.parseInt(b.name.slice(-16, -8), 16) + Number.parseInt(b.name.slice(-8), 16);
        return [seg(n, timeline), seg(n + 1, timeline)];
      });
    expect(own.some((s) => s.startsWith("00000001"))).toBe(true);
    const old = [...kept].filter((f) => f.startsWith("wal_005/0") && !f.includes("history"));
    expect(old.filter((f) => f < `wal_005/${seg(661, 2)}`).sort()).toEqual(
      own.map((s) => `wal_005/${s}.lz4`).sort(),
    );
  });

  it("without finish_lsn, the last backup of the old timeline keeps that timeline's WAL only", () => {
    const before = nightly("2026-10-01", 31).map(({ name, finishTime }) => ({ name, finishTime }));
    const after = nightly("2026-11-01", 46).map((b, i) => ({
      name: `base_${seg(303 + 10 * i, 2)}`,
      finishTime: b.finishTime,
    }));
    const wal2 = Array.from({ length: 470 }, (_, i) => `wal_005/${seg(302 + i, 2)}.lz4`);
    const files = [...storeFiles(before, 310), ...storeFiles(after, 0), ...wal2];
    const plan = planRetention(files, [...before, ...after], TZ);
    expect(plan.keep).toContain(`base_${seg(301)}`);
    for (let n = 301; n <= 310; n += 1) expect(plan.delete).not.toContain(`wal_005/${seg(n)}.lz4`);
    expect(plan.delete).toContain(`wal_005/${seg(302, 2)}.lz4`);
  });

  it("refuses delta backups", () => {
    const backups = [{ name: `base_${seg(5)}_D_${seg(1)}`, finishTime: new Date() }];
    expect(() => planRetention([], backups, TZ)).toThrow(/delta backup/);
  });

  it.each([
    ["no restore", null, 0],
    ["a restore on day 60, every change replayed", 60, 0],
    ["a restore on day 60, back in time by 3 days", 60, 3],
  ])(
    "keeps nothing older than about 11 months: how long an erased client can stay (docs/LGPD.md), with %s",
    (_what, restoredOn, daysBack) => {
      // Every night for two years: a backup, 10 WAL files a day, then retention, as the server does it.
      const start = Date.parse("2027-01-01T06:00:00Z");
      const day = 86_400_000;
      let backups: (RetentionBackup & { finishTime: Date })[] = [];
      let wal: { path: string; day: number }[] = [];
      let timeline = 1;
      let at = 1;
      let oldestBackup = 0;
      let oldestWal = 0;
      for (let i = 0; i < 730; i += 1) {
        if (i === restoredOn) {
          timeline = 2;
          at -= 10 * daysBack;
        }
        const finishTime = new Date(start + i * day);
        backups.push({ name: `base_${seg(at, timeline)}`, finishTime, finishLsn: at * 2 ** 24 + 100 });
        for (let n = 0; n < 10; n += 1) wal.push({ path: `wal_005/${seg(at + n, timeline)}.lz4`, day: i });
        at += 10;
        const names = backups.map((b) => `basebackups_005/${b.name}_backup_stop_sentinel.json`);
        const plan = planRetention([...names, ...wal.map((w) => w.path)], backups, TZ);
        expect(plan.walSkipped).toBeNull();
        const gone = new Set(plan.delete);
        const drop = new Set(plan.drop);
        backups = backups.filter((b) => !drop.has(b.name));
        wal = wal.filter((w) => !gone.has(w.path));
        const age = (b: { finishTime: Date }) => i - (b.finishTime.getTime() - start) / day;
        oldestBackup = Math.max(oldestBackup, ...backups.map(age));
        oldestWal = Math.max(oldestWal, ...wal.map((w) => i - w.day));
      }
      expect(backups.length).toBeLessThanOrEqual(7 + 4 + 12);
      // The copy of 28 February is kept the longest: until the first copy of the next February.
      expect(oldestBackup).toBeLessThanOrEqual(337);
      expect(oldestWal).toBeLessThanOrEqual(337);
      expect(oldestBackup).toBeGreaterThan(300);
    },
  );

  it("finds the backups of a store by their sentinels", () => {
    expect(backupsInFiles(storeFiles(nightly("2026-12-15", 2), 3))).toEqual([
      `base_${seg(1)}`,
      `base_${seg(11)}`,
    ]);
  });

  it("words the retention alert in both languages", () => {
    expect(alertText({ kind: "retention_failed", detail: "offsite bucket: AccessDenied" }, "ru")).toContain(
      "не удалось удалить старые бэкапы",
    );
    expect(
      alertText({ kind: "retention_failed", detail: "offsite bucket: AccessDenied" }, "pt-BR"),
    ).toContain("não foi possível apagar os backups antigos");
  });
});
