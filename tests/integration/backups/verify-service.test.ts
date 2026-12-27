import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { and, asc, eq, gt, max, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { queuedAlerts } from "./queued-alerts";
import { auditEvents, backupRuns, telegramRecipients, users } from "@/db/schema";
import type { DbExecutor } from "@/server/audit";
import {
  encryptedSize,
  manifestChecksum,
  MemoryOffsiteStore,
  offsiteKey,
  runBackupVerify,
  type BackupDriver,
  type BaseBackup,
  type LocalFile,
  type OffsiteDriver,
  type RestoreSession,
} from "@/server/backups";
import { appDatabaseUrl } from "../db/helpers";
import { setRowScope, systemScope } from "@/server/access/rows";
import { backupVerifyJob } from "@/server/jobs/backups";
import { finalFailureAlert } from "@/server/jobs/job-alerts";
import { runJob } from "@/server/jobs/runner";

// B-36b part 2 `backup_verify`, on a real PostgreSQL as the app's own login. Every test runs in a
// transaction that is rolled back; WAL-G and age are a fake driver, the bucket is in memory and
// Telegram is the mock.

const pool = new pg.Pool({ connectionString: appDatabaseUrl(), max: 2 });
const appDb = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const SYSTEM = "7719725688130146336";
const NOW = new Date("2026-12-16T06:40:00Z"); // 03:40 in São Paulo
const ROOT = "/backups/pg/basebackups_005";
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
  const chatId = 100_000_000 + randomBytes(3).readUIntBE(0, 3);
  await tx.insert(telegramRecipients).values({ kind: "user", userId: row.id, chatId });
  return chatId;
}

const backup = (name: string, size: number, finishTime: Date, finishLsn: number): BaseBackup => ({
  name,
  startTime: new Date(finishTime.getTime() - 60_000),
  finishTime,
  compressedSize: size,
  uncompressedSize: size * 6,
  finishLsn,
  userData: null,
});

class FakeDriver implements BackupDriver, OffsiteDriver {
  readonly target = "local";
  readonly baseBackupRoot = ROOT;
  readonly prefix = "/backups/pg";
  backups: BaseBackup[] = [
    backup("base_000000010000000000000005", 6_000_000, new Date("2026-12-15T06:03:00Z"), 0x05000100),
    backup("base_000000010000000000000009", 6_100_000, new Date("2026-12-16T06:03:00Z"), 0x0a000100),
  ];
  manifestLines = [`${"a".repeat(64)}  ${ROOT}/base_000000010000000000000009/tar_partitions/part_1.tar.lz4`];
  listError: Error | null = null;
  files: LocalFile[] = [
    { path: "wal_005/000000010000000000000009.lz4", size: 110 },
    { path: "wal_005/00000001000000000000000A.lz4", size: 120 },
    { path: "basebackups_005/base_000000010000000000000009/tar_partitions/part_1.tar.lz4", size: 9000 },
    { path: "basebackups_005/base_000000010000000000000009_backup_stop_sentinel.json", size: 700 },
  ];
  async pushBase() {}
  async listBase() {
    if (this.listError) throw this.listError;
    return [...this.backups];
  }
  async manifest() {
    return [...this.manifestLines];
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

/** The `full` row B-36a writes for the backup, with the checksum of `lines`. */
async function recordFull(tx: DbExecutor, name: string, lines: string[]) {
  await tx.insert(backupRuns).values({
    kind: "full",
    startedAt: new Date("2026-12-16T06:00:00Z"),
    finishedAt: new Date("2026-12-16T06:03:00Z"),
    status: "ok",
    sizeBytes: 6_100_000,
    location: `local:pg/basebackups_005/${name}`,
    checksum: manifestChecksum(lines, ROOT),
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
    .where(and(eq(auditEvents.entityType, "backup_runs"), gt(auditEvents.seq, since)))
    .orderBy(asc(auditEvents.seq));

const verifyRows = (tx: DbExecutor) =>
  tx.select().from(backupRuns).where(eq(backupRuns.kind, "verify")).orderBy(asc(backupRuns.id));

describe("backup_verify", () => {
  it("passes a recent, unchanged backup and records it, offsite off", async () => {
    await rolledBack(async (tx) => {
      await owner(tx);
      const driver = new FakeDriver();
      await recordFull(tx, "base_000000010000000000000009", driver.manifestLines);
      const since = await lastSeq(tx);
      const result = await runBackupVerify(tx, {
        driver,
        env: {},
        now: () => NOW,
      });
      expect(result).toMatchObject({ backup: "base_000000010000000000000009", ok: true });
      expect(result.checks.map((c) => [c.name, c.ok, c.skipped ?? false])).toEqual([
        ["fresh", true, false],
        ["checksum", true, false],
        ["size", true, false],
        ["offsite", true, true],
      ]);
      const [row] = await verifyRows(tx);
      expect(row).toMatchObject({
        status: "ok",
        location: "local:pg/basebackups_005/base_000000010000000000000009",
        sizeBytes: 6_100_000,
        error: null,
      });
      expect(row.checksum).toBe(manifestChecksum(driver.manifestLines, ROOT));
      expect(await queuedAlerts(tx)).toHaveLength(0);
      const [entry] = await journal(tx, since);
      expect(entry).toMatchObject({ result: "ok" });
      expect(entry.summary).toBe(
        "Проверка бэкапа base_000000010000000000000009: свежий, файлы совпадают, размер в норме",
      );
    });
  });

  it("fails and alerts the owner when the files changed and the backup shrank", async () => {
    await rolledBack(async (tx) => {
      const chat = await owner(tx);
      const driver = new FakeDriver();
      await recordFull(tx, "base_000000010000000000000009", [`${"b".repeat(64)}  ${ROOT}/x`]);
      driver.backups[1].compressedSize = 1_000_000;
      const since = await lastSeq(tx);
      const result = await runBackupVerify(tx, {
        driver,
        env: {},
        now: () => NOW,
      });
      expect(result.ok).toBe(false);
      expect(result.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["checksum", "size"]);
      const [row] = await verifyRows(tx);
      expect(row.status).toBe("failed");
      expect(row.error).toContain("files changed since the backup was made");
      expect(row.error).toContain("less than half");
      expect(await queuedAlerts(tx)).toHaveLength(1);
      expect((await queuedAlerts(tx))[0].chatId).toBe(chat);
      expect((await queuedAlerts(tx))[0].text).toContain("файлы бэкапа изменились, подозрительный размер");
      const [entry] = await journal(tx, since);
      expect(entry).toMatchObject({ result: "error", errorCode: "BACKUP_VERIFY_FAILED" });
    });
  });

  it("fails without a checksum recorded, and when the newest backup is older than 26 hours", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      const later = new Date(NOW.getTime() + 27 * 3_600_000);
      const result = await runBackupVerify(tx, {
        driver,
        env: {},
        now: () => later,
      });
      expect(result.checks.filter((c) => !c.ok).map((c) => c.detail)).toEqual([
        "the newest base backup is 27 h old",
        "no checksum was recorded for base_000000010000000000000009",
      ]);
    });
  });

  it("fails when the offsite copy is off after it worked before (BACKUP_* variables lost)", async () => {
    await rolledBack(async (tx) => {
      await owner(tx);
      const driver = new FakeDriver();
      await recordFull(tx, "base_000000010000000000000009", driver.manifestLines);
      await tx.insert(backupRuns).values({
        kind: "offsite",
        startedAt: new Date("2026-12-15T06:05:00Z"),
        finishedAt: new Date("2026-12-15T06:06:00Z"),
        status: "ok",
        location: "offsite:s3.us-west-004.backblazeb2.com/casa-prumo-backups",
      });
      const result = await runBackupVerify(tx, {
        driver,
        env: {},
        now: () => NOW,
      });
      expect(result.ok).toBe(false);
      expect(result.checks.find((c) => c.name === "offsite")).toMatchObject({
        ok: false,
        detail: expect.stringMatching(/off .*worked before/),
      });
      expect(await queuedAlerts(tx)).toHaveLength(1);
    });
  });

  it("with the offsite copy on, wants every file of the backup and its WAL in the bucket", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      await recordFull(tx, "base_000000010000000000000009", driver.manifestLines);
      const store = new MemoryOffsiteStore();
      for (const file of driver.files.slice(1))
        store.objects.set(offsiteKey(SYSTEM, file.path), Buffer.alloc(encryptedSize(file.size)));
      const options = {
        driver,
        store: () => store,
        env: ENV,
        now: () => NOW,
      };
      let result = await runBackupVerify(tx, options);
      expect(result.checks.at(-1)).toMatchObject({
        name: "offsite",
        ok: false,
        detail:
          "1 of 4 file(s) missing or of another size in memory/test-bucket: wal_005/000000010000000000000009.lz4",
      });
      store.objects.set(offsiteKey(SYSTEM, driver.files[0].path), Buffer.alloc(encryptedSize(110)));
      result = await runBackupVerify(tx, options);
      expect(result.ok).toBe(true);
      expect(result.checks.at(-1)).toMatchObject({
        name: "offsite",
        ok: true,
        detail: "4 file(s) in memory/test-bucket",
      });
      expect((await verifyRows(tx)).map((r) => r.status)).toEqual(["failed", "ok"]);
    });
  });

  it("records and alerts a check that could not run, then throws", async () => {
    await rolledBack(async (tx) => {
      await owner(tx);
      const driver = new FakeDriver();
      driver.listError = new Error("docker compose exec failed: no such service");
      await expect(runBackupVerify(tx, { driver, env: {}, now: () => NOW })).rejects.toThrow(
        /no such service/,
      );
      const [row] = await verifyRows(tx);
      expect(row).toMatchObject({ status: "failed", error: "docker compose exec failed: no such service" });
      expect((await queuedAlerts(tx))[0].text).toContain(
        "ежедневная проверка бэкапа (нет бэкапа) не выполнилась",
      );
    });
  });

  it("fails when there is no base backup at all", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      driver.backups = [];
      const result = await runBackupVerify(tx, {
        driver,
        env: {},
        now: () => NOW,
      });
      expect(result).toMatchObject({ backup: null, ok: false });
      const [row] = await verifyRows(tx);
      expect(row).toMatchObject({ status: "failed", location: "local", error: "there is no base backup" });
    });
  });

  it("one failure of the job run by the worker is one message to the owner (S6)", async () => {
    await rolledBack(async (tx) => {
      await owner(tx);
      const driver = new FakeDriver();
      driver.listError = new Error("docker compose exec failed: no such service");
      const job = backupVerifyJob({ driver, env: {} });
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(
        runJob(
          tx as never,
          job,
          { id: "s6-test", data: {}, retryCount: 0, signal: new AbortController().signal },
          finalFailureAlert(tx, (name) => (name === job.name ? job : undefined)),
        ),
      ).rejects.toThrow(/no such service/);
      log.mockRestore();
      // One message per owner (the database may hold other test owners), all the job's own.
      const outbox = await tx.select().from(schema.notificationOutbox);
      expect(outbox.length).toBeGreaterThan(0);
      expect(new Set(outbox.map((r) => `${r.eventType}:${r.entityType}`))).toEqual(
        new Set(["backupFailed:backup"]),
      );
      expect(new Set(outbox.map((r) => r.userId)).size).toBe(outbox.length);
    });
  });
});
