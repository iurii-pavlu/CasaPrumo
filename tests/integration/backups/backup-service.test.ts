import { randomBytes } from "node:crypto";
import { and, eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { auditEvents, backupRuns, telegramRecipients, users } from "@/db/schema";
import type { DbExecutor } from "@/server/audit";
import {
  checkBackupOverdue,
  checkWalArchiving,
  readArchiverStatus,
  runBaseBackup,
  type ArchiverStatus,
  type BackupDriver,
  type BackupUserData,
  type BaseBackup,
} from "@/server/backups";
import { TelegramMockAdapter } from "@/server/telegram";
import { appDatabaseUrl } from "../db/helpers";

// B-36a, docs/BACKEND.md §9, on a real PostgreSQL as the app's own login. Every test runs in a
// transaction that is rolled back; WAL-G is a fake driver and Telegram is the mock.

const pool = new pg.Pool({ connectionString: appDatabaseUrl(), max: 2 });
const appDb = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const quiet = () => {};

async function rolledBack(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await appDb.transaction(async (tx) => {
      // Rows from `npm run backup` on a dev database must not change the results.
      await tx.delete(backupRuns);
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

/** An owner and a manager, each with a linked Telegram chat; returns their chat ids. */
async function people(tx: DbExecutor) {
  const tag = randomBytes(4).toString("hex");
  const chat = () => 100_000_000 + randomBytes(3).readUIntBE(0, 3);
  const add = async (role: "owner" | "manager", locale: "ru" | "pt-BR") => {
    const [row] = await tx
      .insert(users)
      .values({
        name: `${role} ${tag}`,
        email: `${role}.${tag}@test.example`,
        role,
        locale,
        status: "active",
      })
      .returning({ id: users.id });
    const chatId = chat();
    await tx.insert(telegramRecipients).values({ kind: "user", userId: row.id, chatId });
    return chatId;
  };
  return { owner: await add("owner", "pt-BR"), manager: await add("manager", "ru") };
}

class FakeDriver implements BackupDriver {
  readonly target = "local";
  readonly baseBackupRoot = "/backups/pg/basebackups_005";
  readonly backups: BaseBackup[] = [];
  pushes = 0;
  constructor(readonly failWith: string | null = null) {}

  async pushBase(userData: BackupUserData): Promise<void> {
    this.pushes += 1;
    if (this.failWith) throw new Error(this.failWith);
    const n = this.backups.length + 3;
    this.backups.push({
      name: `base_0000000100000000000000${String(n).padStart(2, "0")}`,
      startTime: new Date(),
      finishTime: new Date(),
      compressedSize: 6_092_515,
      uncompressedSize: 35_039_769,
      userData,
    });
  }
  async listBase(): Promise<BaseBackup[]> {
    return [...this.backups];
  }
  async manifest(name: string): Promise<string[]> {
    return [`${"c".repeat(64)}  ${this.baseBackupRoot}/${name}/tar_partitions/part_1.tar.lz4`];
  }
}

const journal = (tx: DbExecutor, entityId: string) =>
  tx
    .select({ summary: auditEvents.summaryRu, result: auditEvents.result, errorCode: auditEvents.errorCode })
    .from(auditEvents)
    .where(and(eq(auditEvents.entityType, "backup_runs"), eq(auditEvents.entityId, entityId)));

describe("nightly base backup", () => {
  it("records an ok run with size, place and checksum, and a journal entry", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      const telegram = new TelegramMockAdapter({ log: quiet });
      const result = await runBaseBackup(tx, {
        driver,
        source: "schedule",
        attempt: 1,
        alertOnFailure: false,
        client: async () => telegram,
        env: {},
      });
      expect(result.reused).toBe(false);
      expect(result.offsite).toEqual({ state: "off" });
      const [row] = await tx.select().from(backupRuns).where(eq(backupRuns.id, result.runId));
      expect(row).toMatchObject({
        kind: "full",
        status: "ok",
        sizeBytes: 6_092_515,
        location: `local:pg/basebackups_005/${result.backup.name}`,
        checksum: result.checksum,
        error: null,
      });
      expect(row.checksum).toMatch(/^[0-9a-f]{64}$/);
      expect(row.finishedAt).not.toBeNull();
      const [entry] = await journal(tx, result.runId);
      expect(entry).toMatchObject({ result: "ok" });
      expect(entry.summary).toContain("Бэкап базы готов");
      expect(telegram.sent).toHaveLength(0);
    });
  });

  it("does not make a second backup when a scheduled retry finds today's", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      const client = async () => new TelegramMockAdapter({ log: quiet });
      const options = {
        driver,
        source: "schedule" as const,
        attempt: 1,
        alertOnFailure: false,
        client,
        env: {},
      };
      const first = await runBaseBackup(tx, options);
      const retry = await runBaseBackup(tx, { ...options, attempt: 2 });
      expect(driver.pushes).toBe(1);
      expect(retry.reused).toBe(true);
      expect(retry.backup.name).toBe(first.backup.name);
      // A manual backup is always a new one.
      await runBaseBackup(tx, { ...options, source: "manual" });
      expect(driver.pushes).toBe(2);
    });
  });

  it("records a failure; only the last attempt alerts, and only the owner", async () => {
    await rolledBack(async (tx) => {
      const { owner, manager } = await people(tx);
      const telegram = new TelegramMockAdapter({ log: quiet });
      const driver = new FakeDriver("ERROR: stat /backups/pg: permission denied");
      const options = { driver, source: "schedule" as const, client: async () => telegram, env: {} };

      await expect(runBaseBackup(tx, { ...options, attempt: 1, alertOnFailure: false })).rejects.toThrow(
        /permission denied/,
      );
      expect(telegram.sent).toHaveLength(0);
      await expect(runBaseBackup(tx, { ...options, attempt: 4, alertOnFailure: true })).rejects.toThrow();

      const rows = await tx.select().from(backupRuns).where(eq(backupRuns.kind, "full"));
      expect(rows.map((r) => r.status)).toEqual(["failed", "failed"]);
      expect(rows[0].error).toContain("permission denied");
      const chats = telegram.sent.map((m) => m.chatId);
      expect(chats).toContain(owner);
      expect(chats).not.toContain(manager);
      const toOwner = telegram.sent.find((m) => m.chatId === owner)!;
      expect(toOwner.text).toContain("do banco falhou");
      const entries = await journal(tx, rows[1].id);
      expect(entries[0]).toMatchObject({ result: "error", errorCode: "BACKUP_FAILED" });
    });
  });

  it("marks a run cut off hours ago as failed, but not one that may still be running", async () => {
    await rolledBack(async (tx) => {
      const now = new Date("2026-12-15T06:00:00Z");
      const running = (startedAt: string) => ({
        kind: "full" as const,
        startedAt: new Date(startedAt),
        location: "local",
      });
      await tx.insert(backupRuns).values([running("2026-12-14T06:00:00Z"), running("2026-12-15T05:00:00Z")]);
      await runBaseBackup(tx, {
        driver: new FakeDriver(),
        source: "manual",
        attempt: 1,
        alertOnFailure: false,
        client: async () => new TelegramMockAdapter({ log: quiet }),
        env: {},
        now: () => now,
      });
      const rows = await tx
        .select({ startedAt: backupRuns.startedAt, status: backupRuns.status, error: backupRuns.error })
        .from(backupRuns)
        .orderBy(backupRuns.startedAt);
      expect(rows.map((r) => r.status)).toEqual(["failed", "running", "ok"]);
      expect(rows[0].error).toMatch(/Interrupted/);
    });
  });

  it("refuses half-set offsite variables before touching WAL-G", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeDriver();
      await expect(
        runBaseBackup(tx, {
          driver,
          source: "manual",
          attempt: 1,
          alertOnFailure: false,
          client: async () => new TelegramMockAdapter({ log: quiet }),
          env: { BACKUP_S3_BUCKET: "casa-prumo-backups" },
        }),
      ).rejects.toThrow(/BACKUP_S3_ENDPOINT/);
      expect(driver.pushes).toBe(0);
      const [row] = await tx.select().from(backupRuns);
      expect(row.status).toBe("failed");
    });
  });
});

describe("WAL archive watch", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const healthy: ArchiverStatus = {
    archiveMode: "on",
    archivedCount: 10,
    lastArchivedWal: "00000001000000000000000A",
    lastArchivedAt: new Date(now.getTime() - 60_000),
    failedCount: 0,
    lastFailedWal: null,
    lastFailedAt: null,
    waitingCount: 0,
    oldestWaitingAt: null,
  };
  const stuck: ArchiverStatus = {
    ...healthy,
    failedCount: 9,
    lastFailedAt: new Date(now.getTime() - 5_000),
    lastFailedWal: "00000001000000000000000B",
    waitingCount: 4,
    oldestWaitingAt: new Date(now.getTime() - 30 * 60_000),
  };

  it("writes a row and alerts only when the state changes", async () => {
    await rolledBack(async (tx) => {
      const { owner } = await people(tx);
      const telegram = new TelegramMockAdapter({ log: quiet });
      // Each check runs 5 minutes after the one before, as the job does.
      let checks = 0;
      const check = (status: ArchiverStatus) => {
        const at = new Date(now.getTime() + 5 * 60_000 * checks++);
        return checkWalArchiving(tx, {
          client: async () => telegram,
          now: () => at,
          readStatus: async () => status,
        });
      };

      expect((await check(healthy)).changed).toBe(true); // first check records the start
      expect((await check(healthy)).changed).toBe(false);
      expect(telegram.sent).toHaveLength(0);

      expect(await check(stuck)).toMatchObject({ changed: true, health: { ok: false, reason: "waiting" } });
      expect((await check(stuck)).changed).toBe(false);
      expect(telegram.sent.filter((m) => m.chatId === owner)).toHaveLength(1);

      expect((await check(healthy)).changed).toBe(true);
      const toOwner = telegram.sent.filter((m) => m.chatId === owner).map((m) => m.text);
      expect(toOwner).toHaveLength(2);
      expect(toOwner[1]).toContain("voltou a funcionar");

      const rows = await tx
        .select({ status: backupRuns.status })
        .from(backupRuns)
        .where(eq(backupRuns.kind, "wal"));
      expect(rows.map((r) => r.status).sort()).toEqual(["failed", "ok", "ok"]);
      const entries = await journal(tx, "wal");
      expect(entries.filter((e) => e.errorCode === "WAL_ARCHIVE_FAILING")).toHaveLength(1);
    });
  });

  it("reads pg_stat_archiver as the app login without breaking the transaction", async () => {
    await rolledBack(async (tx) => {
      const status = await readArchiverStatus(tx);
      expect(["on", "off", "always"]).toContain(status.archiveMode);
      expect(status.archivedCount).toBeGreaterThanOrEqual(0);
      // The app login may not list pg_wal/archive_status; then the count is unknown, not zero.
      if (status.waitingCount === null) expect(status.oldestWaitingAt).toBeNull();
      const [{ one }] = (await tx.execute(sql`select 1 as one`)).rows as { one: number }[];
      expect(one).toBe(1);
    });
  });
});

describe("04:00 check", () => {
  // 04:00 in São Paulo on Dec 15 is 07:00 UTC; the day there began at 03:00 UTC.
  const now = new Date("2026-12-15T07:00:00Z");
  const full = (startedAt: string, status: "ok" | "failed" | "running") => ({
    kind: "full" as const,
    status,
    startedAt: new Date(startedAt),
    finishedAt: status === "running" ? null : new Date(startedAt),
    location: "local",
  });

  it("alerts when today's only ok backup started before São Paulo midnight", async () => {
    await rolledBack(async (tx) => {
      const { owner } = await people(tx);
      const telegram = new TelegramMockAdapter({ log: quiet });
      await tx
        .insert(backupRuns)
        .values([full("2026-12-15T02:59:00Z", "ok"), full("2026-12-15T06:00:00Z", "failed")]);
      const result = await checkBackupOverdue(tx, { client: async () => telegram, now: () => now });
      expect(result.ok).toBe(false);
      const toOwner = telegram.sent.find((m) => m.chatId === owner)!;
      expect(toOwner.text).toContain("14/12");
      const entries = await journal(tx, "full");
      expect(entries.at(-1)).toMatchObject({ result: "error", errorCode: "BACKUP_OVERDUE" });
    });
  });

  it("is quiet when a backup made after midnight succeeded", async () => {
    await rolledBack(async (tx) => {
      await people(tx);
      const telegram = new TelegramMockAdapter({ log: quiet });
      await tx.insert(backupRuns).values(full("2026-12-15T06:00:00Z", "ok"));
      const result = await checkBackupOverdue(tx, { client: async () => telegram, now: () => now });
      expect(result).toEqual({ ok: true, alert: null });
      expect(telegram.sent).toHaveLength(0);
    });
  });
});
