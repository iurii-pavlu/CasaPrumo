import { describe, expect, it } from "vitest";
import { encryptedSize } from "./age";
import { alertText } from "./alerts";
import { offsiteKey } from "./offsite";
import type { BaseBackup, LocalFile } from "./types";
import { filesOfBackup, freshCheck, MAX_BACKUP_AGE_MS, missingOffsite, sizeCheck, walGaps } from "./verify";
import { backupWalRange, parseBackupList, walSegmentAt, walSegmentOfPath, walSegmentsBetween } from "./walg";

const backup = (
  name: string,
  compressedSize: number,
  finishTime = new Date("2026-12-16T06:05:00Z"),
): BaseBackup => ({
  name,
  startTime: new Date(finishTime.getTime() - 60_000),
  finishTime,
  compressedSize,
  uncompressedSize: compressedSize * 6,
  userData: null,
});

describe("WAL positions", () => {
  it("names the 16 MB WAL file that holds a position", () => {
    expect(walSegmentAt("00000001", 0)).toBe("000000010000000000000000");
    // WAL-G listed start_lsn 150994984 (0x9000028) for base_000000010000000000000009.
    expect(walSegmentAt("00000001", 150_994_984)).toBe("000000010000000000000009");
    expect(walSegmentAt("00000002", 2 ** 32 + 0x0affffff)).toBe("00000002000000010000000A");
    expect(() => walSegmentAt("1", 0)).toThrow();
    expect(() => walSegmentAt("00000001", -1)).toThrow();
  });

  it("gives the WAL range of a base backup from its name and finish position", () => {
    expect(backupWalRange({ name: "base_000000010000000000000009", finishLsn: 150_995_232 })).toEqual({
      first: "000000010000000000000009",
      last: "000000010000000000000009",
    });
    expect(backupWalRange({ name: "base_000000010000000000000009", finishLsn: 0x0b000010 })).toEqual({
      first: "000000010000000000000009",
      last: "00000001000000000000000B",
    });
    expect(backupWalRange({ name: "base_000000010000000000000009" }).last).toBe("000000010000000000000009");
    expect(() => backupWalRange({ name: "base_000000010000000000000009", finishLsn: 0 })).toThrow(/before/);
  });

  it("reads the WAL file of an archive path, the backup label included", () => {
    expect(walSegmentOfPath("wal_005/000000010000000000000009.lz4")).toBe("000000010000000000000009");
    expect(walSegmentOfPath("wal_005/000000010000000000000009.00000028.backup.lz4")).toBe(
      "000000010000000000000009",
    );
    expect(walSegmentOfPath("wal_005/00000002.history.lz4")).toBeNull();
    expect(walSegmentOfPath("basebackups_005/base_000000010000000000000009/metadata.json")).toBeNull();
  });

  it("keeps the finish position WAL-G lists", () => {
    const [listed] = parseBackupList(
      JSON.stringify([
        {
          backup_name: "base_000000010000000000000009",
          start_time: "2026-12-16T02:52:38.151677Z",
          finish_time: "2026-12-16T02:52:39.44343Z",
          compressed_size: 6730035,
          uncompressed_size: 38064993,
          finish_lsn: 150995232,
        },
      ]),
    );
    expect(listed.finishLsn).toBe(150995232);
  });
});

describe("daily backup check", () => {
  const now = new Date("2026-12-16T06:40:00Z");

  it("wants a base backup from the last 26 hours", () => {
    expect(freshCheck(backup("base_000000010000000000000009", 10), now).ok).toBe(true);
    const old = backup(
      "base_000000010000000000000009",
      10,
      new Date(now.getTime() - MAX_BACKUP_AGE_MS - 3_600_000),
    );
    expect(freshCheck(old, now)).toMatchObject({ ok: false, detail: "the newest base backup is 27 h old" });
  });

  it("refuses an empty backup or one under half the size of the one before", () => {
    const before = backup("base_000000010000000000000005", 1000);
    expect(sizeCheck(backup("base_000000010000000000000009", 500), before).ok).toBe(true);
    expect(sizeCheck(backup("base_000000010000000000000009", 499), before)).toMatchObject({ ok: false });
    expect(sizeCheck(backup("base_000000010000000000000009", 0), null)).toMatchObject({ ok: false });
    expect(sizeCheck(backup("base_000000010000000000000009", 1), null).ok).toBe(true);
  });

  const local: LocalFile[] = [
    { path: "wal_005/000000010000000000000008.lz4", size: 100 },
    { path: "wal_005/000000010000000000000009.lz4", size: 110 },
    { path: "wal_005/000000010000000000000009.00000028.backup.lz4", size: 12 },
    { path: "wal_005/00000001000000000000000A.lz4", size: 120 },
    { path: "wal_005/00000001000000000000000B.lz4", size: 130 },
    { path: "basebackups_005/base_000000010000000000000009/metadata.json", size: 600 },
    { path: "basebackups_005/base_000000010000000000000009/tar_partitions/part_1.tar.lz4", size: 9000 },
    { path: "basebackups_005/base_000000010000000000000009_backup_stop_sentinel.json", size: 700 },
    { path: "basebackups_005/base_00000001000000000000000B/metadata.json", size: 600 },
  ];

  it("lists the files a backup needs: its folder, sentinel and WAL range", () => {
    const files = filesOfBackup({ name: "base_000000010000000000000009", finishLsn: 0x0a000100 }, local);
    expect(files.map((f) => f.path)).toEqual([
      "wal_005/000000010000000000000009.lz4",
      "wal_005/000000010000000000000009.00000028.backup.lz4",
      "wal_005/00000001000000000000000A.lz4",
      "basebackups_005/base_000000010000000000000009/metadata.json",
      "basebackups_005/base_000000010000000000000009/tar_partitions/part_1.tar.lz4",
      "basebackups_005/base_000000010000000000000009_backup_stop_sentinel.json",
    ]);
  });

  it("names every WAL file of a range, across a log boundary", () => {
    expect(walSegmentsBetween("0000000100000000000000FE", "000000010000000100000001")).toEqual([
      "0000000100000000000000FE",
      "0000000100000000000000FF",
      "000000010000000100000000",
      "000000010000000100000001",
    ]);
    expect(() => walSegmentsBetween("00000001000000000000000B", "000000010000000000000009")).toThrow();
    expect(() => walSegmentsBetween("000000010000000000000009", "00000002000000000000000A")).toThrow(
      /timelines/,
    );
  });

  it("finds a WAL file of the backup's range that was never archived", () => {
    const backupB = { name: "base_000000010000000000000009", finishLsn: 0x0b000100 };
    expect(walGaps(backupB, local)).toEqual([]);
    const withoutA = local.filter((f) => f.path !== "wal_005/00000001000000000000000A.lz4");
    expect(walGaps(backupB, withoutA)).toEqual(["00000001000000000000000A"]);
    // The .backup label alone does not count as the WAL file.
    const withoutNine = local.filter((f) => f.path !== "wal_005/000000010000000000000009.lz4");
    expect(walGaps(backupB, withoutNine)).toEqual(["000000010000000000000009"]);
  });

  it("finds files missing offsite or of another size", () => {
    const needed = filesOfBackup({ name: "base_000000010000000000000009", finishLsn: 0x09000100 }, local);
    const remote = new Map(needed.map((f) => [offsiteKey("42", f.path), encryptedSize(f.size)]));
    expect(missingOffsite(needed, remote, "42")).toEqual([]);
    remote.delete(offsiteKey("42", "wal_005/000000010000000000000009.lz4"));
    remote.set(offsiteKey("42", "basebackups_005/base_000000010000000000000009/metadata.json"), 600);
    expect(missingOffsite(needed, remote, "42")).toEqual([
      "wal_005/000000010000000000000009.lz4",
      "basebackups_005/base_000000010000000000000009/metadata.json",
    ]);
    expect(missingOffsite(needed, remote, "other")).toHaveLength(needed.length);
  });

  it("tells the owner which checks failed, in their language", () => {
    const alert = {
      kind: "verify_failed" as const,
      backup: "base_000000010000000000000009",
      failed: ["checksum" as const, "offsite" as const],
      detail: "files changed",
    };
    expect(alertText(alert, "ru")).toContain("файлы бэкапа изменились, неполная копия во внешнем хранилище");
    expect(alertText(alert, "pt-BR")).toContain("os arquivos do backup mudaram, cópia externa incompleta");
    expect(alertText({ ...alert, failed: [], detail: "docker is down" }, "ru")).toContain(
      "не выполнилась. Причина: docker is down",
    );
  });
});
