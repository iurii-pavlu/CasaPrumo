import { randomBytes } from "node:crypto";
import { and, eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { auditEvents, backupRuns, telegramRecipients, users } from "@/db/schema";
import { withAudit, type DbExecutor } from "@/server/audit";
import {
  restoreFreeBytesNeeded,
  runRestoreTest,
  type BaseBackup,
  type RestoreTestDriver,
} from "@/server/backups";
import { databaseUrl } from "../db/helpers";
import { queuedAlerts } from "./queued-alerts";

// B-37a `restore_test` on a real PostgreSQL, as the worker's login (it switches the WAL file).
// Every test runs in a transaction that is rolled back; the restore itself is a fake that reads
// the same database back, as a faithful copy would, or changes what it reads. Alerts are queued (B-32b).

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

/**
 * One journal entry in the rolled-back transaction, so the live journal is never empty here:
 * on a fresh database the journal checks would otherwise compare two empty journals and pass.
 */
const journalOnce = (tx: DbExecutor) =>
  withAudit(tx, { actorType: "system", channel: "schedule" }, async (_inner, audit) => {
    audit.record({
      section: "settings",
      action: "update",
      summaryRu: "тест: запись в журнале перед проверкой копии",
    });
  });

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
      const { driver, calls } = fakeDriver(tx);
      const result = await runRestoreTest(tx, { driver, sleep: noWait });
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
      expect(await queuedAlerts(tx)).toHaveLength(0);
    });
  });

  it("fails a copy whose journal or rows differ and alerts the owner", async () => {
    await rolledBack(async (tx) => {
      await journalOnce(tx);
      const chat = await ownerChat(tx);
      const { driver } = fakeDriver(tx, (s) => {
        s.auditHash = "not-the-live-hash";
        (s.tables as Record<string, number>).users = 0;
      });
      const result = await runRestoreTest(tx, { driver, sleep: noWait });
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
      const message = (await queuedAlerts(tx)).find((m) => m.chatId === chat)!;
      expect(message.text).toContain("проверка восстановления не пройдена");
    });
  });

  it("fails a copy whose journal came back empty while the live one has entries", async () => {
    await rolledBack(async (tx) => {
      await journalOnce(tx);
      const { driver } = fakeDriver(tx, (snapshot) => {
        snapshot.auditSeq = null;
        snapshot.auditHash = null;
      });
      const result = await runRestoreTest(tx, { driver, sleep: noWait });
      expect(result.ok).toBe(false);
      expect(result.checks.find((c) => c.name === "journal")).toMatchObject({
        ok: false,
        detail: "the restored journal is empty",
      });
      const [row] = await tx.select().from(backupRuns).where(eq(backupRuns.id, result.runId));
      expect(row.status).toBe("failed");
    });
  });

  it("tests a copy from another store without asking it to be current", async () => {
    await rolledBack(async (tx) => {
      const { driver, calls } = fakeDriver(tx);
      const result = await runRestoreTest(tx, {
        driver,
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
      const { driver } = fakeDriver(tx);
      driver.restoreSnapshot = async () => {
        throw new Error("wal-g backup-fetch failed: object not found");
      };
      await expect(runRestoreTest(tx, { driver, sleep: noWait })).rejects.toThrow("object not found");
      const runs = await tx.select().from(backupRuns).where(eq(backupRuns.kind, "restore_test"));
      expect(runs.at(-1)).toMatchObject({ status: "failed" });
      expect((await queuedAlerts(tx)).find((m) => m.chatId === chat)?.text).toContain("object not found");

      driver.listBaseAt = async () => [];
      await expect(runRestoreTest(tx, { driver, sleep: noWait })).rejects.toThrow(
        "there is no base backup in /backups/pg",
      );
    });
  });

  it("waits for a running base backup and asks the copy's disk for room first", async () => {
    await rolledBack(async (tx) => {
      const [nightly] = await tx
        .insert(backupRuns)
        .values({ kind: "full", startedAt: new Date() })
        .returning({ id: backupRuns.id });
      const { driver } = fakeDriver(tx);
      let asked: number | undefined;
      const restore = driver.restoreSnapshot;
      driver.restoreSnapshot = async (store, name, snapshotSql, signal, options) => {
        asked = options?.minFreeBytes;
        return restore(store, name, snapshotSql, signal, options);
      };
      let waits = 0;
      // The nightly backup finishes while the test waits for it.
      const sleep = async () => {
        waits += 1;
        if (waits === 1)
          await tx
            .update(backupRuns)
            .set({ status: "ok", finishedAt: new Date() })
            .where(eq(backupRuns.id, nightly.id));
      };
      const result = await runRestoreTest(tx, { driver, sleep });
      expect(result.ok).toBe(true);
      expect(waits).toBeGreaterThanOrEqual(1);
      expect(asked).toBe(restoreFreeBytesNeeded(result.live!.bytes));
    });
  });

  it("refuses to start while a base backup keeps running", async () => {
    await rolledBack(async (tx) => {
      await tx.insert(backupRuns).values({ kind: "full", startedAt: new Date() });
      const { driver, calls } = fakeDriver(tx);
      await expect(runRestoreTest(tx, { driver, sleep: noWait })).rejects.toThrow(
        "a base backup is still running",
      );
      expect(calls).toEqual([]);
    });
  });
});
