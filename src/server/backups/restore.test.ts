import { describe, expect, it } from "vitest";
import { lastChangeOf, recoveryTargetTime } from "./docker-driver";
import { encryptedSize } from "./age";
import { MemoryOffsiteStore } from "./offsite-store";
import { findRestorePoint, parseRestoreTime } from "./restore";
import type { BaseBackup } from "./types";

describe("the moment of a point-in-time restore (B-37b)", () => {
  it("takes a time with its offset or Z", () => {
    expect(parseRestoreTime("2026-12-20T18:30:00-03:00").toISOString()).toBe("2026-12-20T21:30:00.000Z");
    expect(parseRestoreTime("2026-12-20T21:30:00Z").toISOString()).toBe("2026-12-20T21:30:00.000Z");
    expect(parseRestoreTime(" 2026-12-20T18:30-03:00 ").toISOString()).toBe("2026-12-20T21:30:00.000Z");
  });

  it("refuses a bare local time, a date alone and nonsense", () => {
    for (const text of ["2026-12-20T18:30:00", "2026-12-20", "ontem 18:30", "2026-13-40T99:00:00Z"])
      expect(() => parseRestoreTime(text)).toThrow("not a time with its offset");
  });
});

describe("recovery_target_time as PostgreSQL takes it (B-37b)", () => {
  it("writes UTC with a numeric offset, never Z", () => {
    expect(recoveryTargetTime(parseRestoreTime("2026-12-20T21:11:34-03:00"))).toBe(
      "2026-12-21 00:11:34.000+00",
    );
  });
});

describe("what a restore reads before it decides (B-37b)", () => {
  const SYSTEM = "7719632750200889379";
  const STORE = "/backups/offsite-restore";
  const backup: BaseBackup = {
    name: "base_000000010000000000000003",
    startTime: new Date("2026-12-20T06:00:00Z"),
    finishTime: new Date("2026-12-20T06:01:00Z"),
    compressedSize: 1,
    uncompressedSize: 1,
    finishLsn: 0x3000100,
    systemId: SYSTEM,
    userData: null,
  };
  const wal = "wal_005/000000010000000000000004.lz4";
  const driver = {
    listBaseAt: async () => [backup],
    timelinesAt: async () => ({ timelines: [], highest: 1 }),
    listFiles: async () => [{ path: wal, size: 10 }],
  };
  const env = {
    BACKUP_S3_ENDPOINT: "https://s3.example.com",
    BACKUP_S3_BUCKET: "copies",
    BACKUP_S3_ACCESS_KEY_ID: "id",
    BACKUP_S3_SECRET_ACCESS_KEY: "secret",
  };

  it("compares the folder with the bucket of the same database only", async () => {
    const store = new MemoryOffsiteStore();
    store.objects.set(`pg/${SYSTEM}/${wal}.age`, Buffer.alloc(encryptedSize(10)));
    store.objects.set("pg/1111/wal_005/00000007.history.lz4.age", Buffer.alloc(300));
    const find = () => findRestorePoint(driver, STORE, null, { env, offsite: () => store });
    expect(await find()).toMatchObject({ backup, timeline: 1, highest: 1, leftOut: null });
    store.objects.set(`pg/${SYSTEM}/wal_005/00000002.history.lz4.age`, Buffer.alloc(300));
    await expect(find()).rejects.toThrow(/timeline 2 is not in it.*step 7/);
  });

  it("stops when the bucket does not answer, and needs none with the offsite copy off", async () => {
    const store = new MemoryOffsiteStore();
    store.list = async () => {
      throw new Error("no route");
    };
    await expect(findRestorePoint(driver, STORE, null, { env, offsite: () => store })).rejects.toThrow(
      /does not answer.*no route/,
    );
    expect(await findRestorePoint(driver, STORE, null, { env: {} })).toMatchObject({ timeline: 1 });
  });

  it("says what to do with an empty folder", async () => {
    await expect(
      findRestorePoint({ ...driver, listBaseAt: async () => [] }, STORE, null, { env: {} }),
    ).rejects.toThrow(/no base backup in \/backups\/offsite-restore: run the offsite-restore step/);
  });
});

describe("the last change that came back", () => {
  it("is read from cp-restore-settle, and is nothing when no transaction was replayed", () => {
    expect(lastChangeOf("@@last@@ 2026-12-28T21:29:58.120Z\n")?.toISOString()).toBe(
      "2026-12-28T21:29:58.120Z",
    );
    expect(lastChangeOf("@@last@@ \n")).toBeNull();
  });
});
