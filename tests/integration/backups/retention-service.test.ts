import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { and, asc, eq, gt, max, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { queuedAlerts } from "./queued-alerts";
import { auditEvents, backupRuns, telegramRecipients, users } from "@/db/schema";
import type { DbExecutor } from "@/server/audit";
import {
  MemoryOffsiteStore,
  offsiteKey,
  runBackupRetention,
  type BackupDriver,
  type BaseBackup,
  type LocalFile,
  type OffsiteDriver,
  type RestoreSession,
  type RetentionDriver,
} from "@/server/backups";
import { appDatabaseUrl } from "../db/helpers";
import { setRowScope, systemScope } from "@/server/access/rows";

// B-36b part 2b retention, on a real PostgreSQL as the app's own login. Every test runs in a
// transaction that is rolled back; WAL-G is a fake driver, the bucket is in memory and Telegram is
// the mock.

const pool = new pg.Pool({ connectionString: appDatabaseUrl(), max: 2 });
const appDb = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const SYSTEM = "7719725688130146336";
const NOW = new Date("2026-12-16T06:52:00Z"); // 03:52 in São Paulo
const ENV = {
  BACKUP_S3_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
  BACKUP_S3_BUCKET: "casa-prumo-backups",
  BACKUP_S3_ACCESS_KEY_ID: "key-id",
  BACKUP_S3_SECRET_ACCESS_KEY: "secret",
  BACKUP_AGE_RECIPIENT: "age1l639uf2uvq7h6mfzth0krcgawpy4n3cq5ezk924wzwg6qgnuhp5qrul8rz",
};

async function rolledBack(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await appDb.transaction(async (tx) => {
      await tx.delete(backupRuns);
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

async function owner(tx: DbExecutor) {
  const tag = randomBytes(4).toString("hex");
  // The test marks its fixture rows as the server's (S5b: unmarked app writes to users are refused).
  await setRowScope(tx, systemScope);
  const [row] = await tx
    .insert(users)
    .values({
      name: `owner ${tag}`,
      email: `owner.${tag}@test.example`,
      role: "owner",
      locale: "ru",
      status: "active",
    })
    .returning({ id: users.id });
  await tx
    .insert(telegramRecipients)
    .values({ kind: "user", userId: row.id, chatId: 100_000_000 + randomBytes(3).readUIntBE(0, 3) });
}

const hex = (n: number) => n.toString(16).toUpperCase().padStart(8, "0");
const seg = (n: number) => `00000001${hex(Math.floor(n / 256))}${hex(n % 256)}`;
const name = (n: number) => `base_${seg(n)}`;
const DAY = 86_400_000;
const FIRST = Date.parse("2026-11-27T06:03:00Z");

/** Backup i (0 = Nov 27 … 19 = Dec 16) starts at WAL file 100 + 10 i and ends in the next one. */
const nightly: BaseBackup[] = Array.from({ length: 20 }, (_, i) => ({
  name: name(100 + 10 * i),
  startTime: new Date(FIRST + i * DAY - 180_000),
  finishTime: new Date(FIRST + i * DAY),
  compressedSize: 6_000_000,
  uncompressedSize: 36_000_000,
  finishLsn: (101 + 10 * i) * 2 ** 24 + 100,
  userData: null,
}));

function filesOf(backups: readonly BaseBackup[], walFrom: number, walTo: number): LocalFile[] {
  const files: LocalFile[] = [];
  for (const b of backups)
    files.push(
      { path: `basebackups_005/${b.name}/metadata.json`, size: 500 },
      { path: `basebackups_005/${b.name}/tar_partitions/part_1.tar.lz4`, size: 9000 },
      { path: `basebackups_005/${b.name}_backup_stop_sentinel.json`, size: 700 },
    );
  for (let n = walFrom; n <= walTo; n += 1) files.push({ path: `wal_005/${seg(n)}.lz4`, size: 100 });
  return files;
}

class FakeDriver implements BackupDriver, OffsiteDriver, RetentionDriver {
  readonly target = "local";
  readonly baseBackupRoot = "/backups/pg/basebackups_005";
  readonly prefix = "/backups/pg";
  backups = [...nightly];
  files = filesOf(nightly, 100, 300);
  removed: { paths: string[]; backups: string[] }[] = [];
  async pushBase() {}
  async listBase() {
    return [...this.backups];
  }
  async manifest(): Promise<string[]> {
    return [];
  }
  async remove(paths: readonly string[], backups: readonly string[]) {
    this.removed.push({ paths: [...paths], backups: [...backups] });
    const gone = new Set(paths);
    this.files = this.files.filter((f) => !gone.has(f.path));
    this.backups = this.backups.filter((b) => !backups.includes(b.name));
  }
  async systemIdentifier() {
    return SYSTEM;
  }
  async listFiles() {
    return [...this.files];
  }
  encrypt(): Readable {
    throw new Error("not used here");
  }
  async openRestore(): Promise<RestoreSession> {
    throw new Error("not used here");
  }
  async manifestAt(): Promise<string[]> {
    return [];
  }
}

class FailingStore extends MemoryOffsiteStore {
  override async delete(): Promise<void> {
    throw new Error("AccessDenied: the key may not delete files");
  }
}

/** The bucket as the copy leaves it: every local file, plus two older backups only kept offsite. */
function bucketFor(driver: FakeDriver, store = new MemoryOffsiteStore()) {
  const older = [
    { ...nightly[0], name: name(10), finishTime: new Date(FIRST - 60 * DAY) }, // time unknown here and in the database
    { ...nightly[0], name: name(20), finishTime: new Date(FIRST + DAY - 3_600_000) }, // Nov 28, its full row is in the database
  ];
  for (const file of [...filesOf(older, 10, 99), ...driver.files])
    store.objects.set(offsiteKey(SYSTEM, file.path), Buffer.alloc(1));
  return store;
}

async function verified(tx: DbExecutor, status: "ok" | "failed", at = new Date(NOW.getTime() - 12 * 60_000)) {
  await tx.insert(backupRuns).values({
    kind: "verify",
    startedAt: at,
    finishedAt: at,
    status,
    location: `local:pg/basebackups_005/${nightly[19].name}`,
  });
}

async function lastSeq(tx: DbExecutor): Promise<number> {
  const [row] = await tx.select({ seq: max(auditEvents.seq) }).from(auditEvents);
  return Number(row?.seq ?? 0);
}

const journal = (tx: DbExecutor, since: number) =>
  tx
    .select({ summary: auditEvents.summaryRu, result: auditEvents.result, errorCode: auditEvents.errorCode })
    .from(auditEvents)
    .where(and(eq(auditEvents.entityId, "retention"), gt(auditEvents.seq, since)))
    .orderBy(asc(auditEvents.seq));

// Kept of Nov 27 … Dec 16: 7 days (Dec 10-16), the weeks of Dec 6 and Nov 29, the month of Nov 30.
const KEPT = [2, 3, 9, 13, 14, 15, 16, 17, 18, 19].map((i) => nightly[i].name);
const DROPPED = nightly.map((b) => b.name).filter((n) => !KEPT.includes(n));

describe("backup retention", () => {
  it("does nothing without a passed check today, and says so in the journal", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      const store = bucketFor(driver);
      const options = {
        driver,
        store: () => store,
        env: ENV,
        now: () => NOW,
      };
      const since = await lastSeq(tx);
      expect(await runBackupRetention(tx, options)).toEqual({
        state: "skipped",
        reason: "the daily backup check has never run",
      });
      await verified(tx, "ok", new Date(NOW.getTime() - DAY));
      expect(await runBackupRetention(tx, options)).toMatchObject({
        reason: "the daily backup check has not run today",
      });
      await verified(tx, "failed");
      expect(await runBackupRetention(tx, options)).toMatchObject({
        reason: "today's backup check did not pass",
      });
      expect(driver.removed).toEqual([]);
      expect(store.deletes).toEqual([]);
      expect((await journal(tx, since)).map((e) => e.summary)).toEqual([
        "Старые бэкапы не удалялись: сегодня не было успешной проверки бэкапа",
        "Старые бэкапы не удалялись: сегодня не было успешной проверки бэкапа",
        "Старые бэкапы не удалялись: сегодняшняя проверка бэкапа не пройдена",
      ]);
    });
  });

  it("keeps 7 daily, 4 weekly and 12 monthly here and offsite, and deletes the rest", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      const store = bucketFor(driver);
      await verified(tx, "ok");
      await tx.insert(backupRuns).values({
        kind: "full",
        startedAt: new Date(FIRST + DAY - 3_700_000),
        finishedAt: new Date(FIRST + DAY - 3_600_000),
        status: "ok",
        location: `local:pg/basebackups_005/${name(20)}`,
      });
      const since = await lastSeq(tx);
      const result = await runBackupRetention(tx, {
        driver,
        store: () => store,
        env: ENV,
        now: () => NOW,
      });
      if (result.state !== "ok") throw new Error("expected ok");
      expect(result.verified).toBe(nightly[19].name);
      expect(result.local.keep).toEqual(KEPT);
      expect(result.local.drop).toEqual(DROPPED);
      // Here: the dropped backups and the WAL older than Dec 10 (file 230) outside the kept backups' own.
      expect(driver.backups.map((b) => b.name)).toEqual(KEPT);
      const localWal = driver.files.filter((f) => f.path.startsWith("wal_005/")).map((f) => f.path);
      expect(localWal[0]).toBe(`wal_005/${seg(120)}.lz4`);
      expect(localWal).not.toContain(`wal_005/${seg(122)}.lz4`);
      expect(localWal).toContain(`wal_005/${seg(230)}.lz4`);
      expect(driver.removed[0].paths[0]).toMatch(/_backup_stop_sentinel\.json$/);
      // Offsite: the same, plus the Nov 28 backup known from its full row; the one of unknown time stays.
      expect(result.offsite?.drop).toEqual([name(20), ...DROPPED]);
      expect(result.offsite?.keep).toEqual([name(10), ...KEPT]);
      const left = [...store.objects.keys()];
      for (const n of DROPPED) expect(left.some((k) => k.includes(n))).toBe(false);
      expect(left.some((k) => k.includes(name(20)))).toBe(false);
      expect(left).toContain(offsiteKey(SYSTEM, `basebackups_005/${name(10)}_backup_stop_sentinel.json`));
      // Nothing the local store still holds was deleted offsite.
      for (const file of driver.files) expect(left).toContain(offsiteKey(SYSTEM, file.path));
      expect(store.deletes[0]).toMatch(/_backup_stop_sentinel\.json\.age$/);
      const [entry] = await journal(tx, since);
      expect(entry.result).toBe("ok");
      expect(entry.summary).toMatch(
        /^Удалены старые бэкапы \(храним 7 дневных, 4 недельных, 12 месячных\): на этом компьютере 10 бэкап\(ов\) и \d+ файл\(ов\) WAL/,
      );
      expect(entry.summary).toContain("во внешнем хранилище 11 бэкап(ов)");
    });
  });

  it("counts a backup the database forgot (a restore back in time) from its upload, not as kept for ever", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      const store = bucketFor(driver);
      await verified(tx, "ok");
      // No `full` row and gone from this machine: both were uploaded on Nov 28, an hour apart.
      for (const [n, at] of [
        [10, FIRST + DAY - 7_200_000],
        [20, FIRST + DAY - 3_600_000],
      ] as const)
        store.times.set(
          offsiteKey(SYSTEM, `basebackups_005/${name(n)}_backup_stop_sentinel.json`),
          new Date(at),
        );
      const result = await runBackupRetention(tx, { driver, store: () => store, env: ENV, now: () => NOW });
      if (result.state !== "ok") throw new Error("expected ok");
      expect(result.offsite?.drop).toEqual([name(10), name(20), ...DROPPED]);
      expect(result.offsite?.keep).toEqual(KEPT);
    });
  });

  it("changes nothing on a dry run", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      const store = bucketFor(driver);
      const before = store.objects.size;
      const result = await runBackupRetention(tx, {
        driver,
        store: () => store,
        env: ENV,
        now: () => NOW,
        dryRun: true,
      });
      // The plan is shown even before today's check, but nothing is deleted or recorded.
      expect(result.state).toBe("skipped");
      await verified(tx, "ok");
      const since = await lastSeq(tx);
      const planned = await runBackupRetention(tx, {
        driver,
        store: () => store,
        env: ENV,
        now: () => NOW,
        dryRun: true,
      });
      expect(planned).toMatchObject({ state: "ok", dryRun: true, local: { drop: DROPPED } });
      expect(driver.removed).toEqual([]);
      expect(store.objects.size).toBe(before);
      expect(await journal(tx, since)).toEqual([]);
    });
  });

  it("alerts the owner and records it when the bucket refuses to delete", async () => {
    await rolledBack(async (tx) => {
      await owner(tx);
      const driver = new FakeDriver();
      const store = bucketFor(driver, new FailingStore());
      await verified(tx, "ok");
      const since = await lastSeq(tx);
      await expect(
        runBackupRetention(tx, {
          driver,
          store: () => store,
          env: ENV,
          now: () => NOW,
        }),
      ).rejects.toThrow(/AccessDenied/);
      expect(driver.backups.map((b) => b.name)).toEqual(KEPT);
      expect(await queuedAlerts(tx)).toHaveLength(1);
      expect((await queuedAlerts(tx))[0].text).toContain("не удалось удалить старые бэкапы");
      expect((await queuedAlerts(tx))[0].text).toContain("offsite bucket: AccessDenied");
      const [entry] = await journal(tx, since);
      expect(entry).toMatchObject({ result: "error", errorCode: "BACKUP_RETENTION_FAILED" });
    });
  });

  it("with the offsite copy off, works on this machine only", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      await verified(tx, "ok");
      const result = await runBackupRetention(tx, {
        driver,
        env: {},
        now: () => NOW,
      });
      expect(result).toMatchObject({ state: "ok", offsite: null, local: { drop: DROPPED } });
    });
  });
});
