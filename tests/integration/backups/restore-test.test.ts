import { randomBytes } from "node:crypto";
import { and, eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { auditEvents, backupRuns, telegramRecipients, users } from "@/db/schema";
import type { DbExecutor } from "@/server/audit";
import { runRestoreTest, type BaseBackup, type RestoreTestDriver } from "@/server/backups";
import { TelegramMockAdapter } from "@/server/telegram";
import { databaseUrl } from "../db/helpers";

// B-37a `restore_test` on a real PostgreSQL, as the worker's login (it switches the WAL file).
// Every test runs in a transaction that is rolled back; the restore itself is a fake that reads
// the same database back, as a faithful copy would, or changes what it reads.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const NAME = "base_000000010000000000000007";
const backup = { name: NAME } as BaseBackup;

async function rolledBack(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

async function ownerChat(tx: DbExecutor): Promise<number> {
  const tag = randomBytes(4).toString("hex");
  const [row] = await tx
    .insert(users)
    .values({ name: `Dono ${tag}`, email: `dono-${tag}@casaprumo.example`, role: "owner", status: "active" })
    .returning({ id: users.id });
  const chatId = 100_000_000 + randomBytes(3).readUIntBE(0, 3);
  await tx.insert(telegramRecipients).values({ kind: "user", userId: row.id, chatId });
  return chatId;
}

/** A restore that reads this database back through `change`. */
function fakeDriver(tx: DbExecutor, change: (snapshot: Record<string, unknown>) => void = () => {}) {
  const calls: string[] = [];
  const driver: RestoreTestDriver = {
    target: "local",
    prefix: "/backups/pg",
    listBaseAt: async (store) => (calls.push(`list ${store}`), [backup]),
    restoreSnapshot: async (store, name, snapshotSql) => {
      calls.push(`restore ${store} ${name}`);
      const { rows } = await tx.execute<{ s: string }>(sql.raw(`select (${snapshotSql}) as s`));
      const snapshot = JSON.parse(rows[0].s) as Record<string, unknown>;
      change(snapshot);
      return { output: JSON.stringify(snapshot), replayedWal: 3 };
    },
  };
  return { driver, calls };
}

const noWait = async () => {};
const journalOf = (tx: DbExecutor, runId: string) =>
  tx
    .select({ summary: auditEvents.summaryRu, result: auditEvents.result, errorCode: auditEvents.errorCode })
    .from(auditEvents)
    .where(and(eq(auditEvents.entityType, "backup_runs"), eq(auditEvents.entityId, runId)));

describe("restore test (B-37a)", () => {
  it("restores the newest backup of the live store, compares it and records the result", async () => {
    await rolledBack(async (tx) => {
      const telegram = new TelegramMockAdapter({ log: () => {} });
      const { driver, calls } = fakeDriver(tx);
      const result = await runRestoreTest(tx, { driver, client: async () => telegram, sleep: noWait });
      expect(calls).toEqual(["list /backups/pg", `restore /backups/pg ${NAME}`]);
      expect(result.ok).toBe(true);
      expect(result.checks.map((c) => [c.name, c.ok])).toEqual([
        ["starts", true],
        ["journal", true],
        ["recent", true],
        ["tables", true],
      ]);
      const [row] = await tx.select().from(backupRuns).where(eq(backupRuns.id, result.runId));
      expect(row).toMatchObject({
        kind: "restore_test",
        status: "ok",
        location: `local:pg/basebackups_005/${NAME}`,
      });
      expect(row.sizeBytes).toBeGreaterThan(0);
      const [entry] = await journalOf(tx, result.runId);
      expect(entry.summary).toMatch(
        new RegExp(
          `^Проверка восстановления ${NAME}: база запускается, журнал совпадает, свежие данные на месте, таблицы на месте; \\d+ мин$`,
        ),
      );
      expect(entry.result).toBe("ok");
      expect(telegram.sent).toHaveLength(0);
    });
  });

  it("fails a copy whose journal or rows differ and alerts the owner", async () => {
    await rolledBack(async (tx) => {
      const chat = await ownerChat(tx);
      const telegram = new TelegramMockAdapter({ log: () => {} });
      const { driver } = fakeDriver(tx, (s) => {
        s.auditHash = "not-the-live-hash";
        (s.tables as Record<string, number>).users = 0;
      });
      const result = await runRestoreTest(tx, { driver, client: async () => telegram, sleep: noWait });
      expect(result.ok).toBe(false);
      expect(result.checks.find((c) => c.name === "journal")).toMatchObject({ ok: false });
      expect(result.checks.find((c) => c.name === "tables")?.detail).toMatch(
        /^row counts differ: users 0 of \d+$/,
      );
      const [row] = await tx.select().from(backupRuns).where(eq(backupRuns.id, result.runId));
      expect(row.status).toBe("failed");
      expect(row.error).toContain("differs from the live journal");
      const [entry] = await journalOf(tx, result.runId);
      expect(entry).toMatchObject({ result: "error", errorCode: "RESTORE_TEST_FAILED" });
      const message = telegram.sent.find((m) => m.chatId === chat)!;
      expect(message.text).toContain("проверка восстановления не пройдена");
    });
  });

  it("tests a copy from another store without asking it to be current", async () => {
    await rolledBack(async (tx) => {
      const telegram = new TelegramMockAdapter({ log: () => {} });
      const { driver, calls } = fakeDriver(tx);
      const result = await runRestoreTest(tx, {
        driver,
        client: async () => telegram,
        store: "/backups/offsite-restore",
        sleep: noWait,
      });
      expect(calls[1]).toBe(`restore /backups/offsite-restore ${NAME}`);
      expect(result.checks.find((c) => c.name === "recent")).toMatchObject({ ok: true, skipped: true });
      const [row] = await tx.select().from(backupRuns).where(eq(backupRuns.id, result.runId));
      expect(row.location).toBe(`local:offsite-restore:pg/basebackups_005/${NAME}`);
    });
  });

  it("records and alerts a restore that cannot run, and refuses a store with no backup", async () => {
    await rolledBack(async (tx) => {
      const chat = await ownerChat(tx);
      const telegram = new TelegramMockAdapter({ log: () => {} });
      const { driver } = fakeDriver(tx);
      driver.restoreSnapshot = async () => {
        throw new Error("wal-g backup-fetch failed: object not found");
      };
      await expect(
        runRestoreTest(tx, { driver, client: async () => telegram, sleep: noWait }),
      ).rejects.toThrow("object not found");
      const runs = await tx.select().from(backupRuns).where(eq(backupRuns.kind, "restore_test"));
      expect(runs.at(-1)).toMatchObject({ status: "failed" });
      expect(telegram.sent.find((m) => m.chatId === chat)?.text).toContain("object not found");

      driver.listBaseAt = async () => [];
      await expect(
        runRestoreTest(tx, { driver, client: async () => telegram, sleep: noWait }),
      ).rejects.toThrow("there is no base backup in /backups/pg");
    });
  });
});
