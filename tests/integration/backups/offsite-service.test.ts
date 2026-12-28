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
  encryptedSize,
  MemoryOffsiteStore,
  runOffsiteCopy,
  type LocalFile,
  type OffsiteDriver,
  type OffsiteStore,
  type RestoreSession,
} from "@/server/backups";
import { appDatabaseUrl } from "../db/helpers";
import { setRowScope, systemScope } from "@/server/access/rows";

// B-36b, docs/adr/0013-backups-offsite.md, on a real PostgreSQL as the app's own login. Every
// test runs in a transaction that is rolled back; age is a fake driver, the bucket is in memory
// and Telegram is the mock.

const pool = new pg.Pool({ connectionString: appDatabaseUrl(), max: 2 });
const appDb = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const SYSTEM = "7719720271917760547";
const BASE = "base_000000010000000000000003";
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

/** An owner with a linked Telegram chat; returns the chat id. */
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

/** Local backup files; "encryption" pads each file to its real age size. */
class FakeOffsiteDriver implements OffsiteDriver {
  readonly prefix = "/backups/pg";
  files: LocalFile[] = [
    { path: "wal_005/000000010000000000000003.lz4", size: 70_000 },
    { path: `basebackups_005/${BASE}/tar_partitions/part_001.tar.lz4`, size: 6_000_000 },
    { path: `basebackups_005/${BASE}_backup_stop_sentinel.json`, size: 900 },
  ];
  async systemIdentifier() {
    return SYSTEM;
  }
  async listFiles() {
    return [...this.files];
  }
  encrypt(path: string): Readable {
    const file = this.files.find((f) => f.path === path)!;
    return Readable.from([Buffer.alloc(encryptedSize(file.size))]);
  }
  async openRestore(): Promise<RestoreSession> {
    throw new Error("not used here");
  }
  async manifestAt(): Promise<string[]> {
    return [];
  }
}

/** A bucket that refuses every upload, as with wrong keys. */
class RefusingStore extends MemoryOffsiteStore {
  async put(): Promise<void> {
    throw new Error("The request signature we calculated does not match the signature you provided");
  }
}

const offsiteRows = (tx: DbExecutor) =>
  tx.select().from(backupRuns).where(eq(backupRuns.kind, "offsite")).orderBy(asc(backupRuns.id));

/** Journal entries about backups made after `since` (the journal is append-only, so a dev
 * database keeps entries from earlier manual runs). */
const journal = (tx: DbExecutor, since: number) =>
  tx
    .select({ summary: auditEvents.summaryRu, result: auditEvents.result, errorCode: auditEvents.errorCode })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.entityType, "backup_runs"),
        eq(auditEvents.action, "backup"),
        gt(auditEvents.seq, since),
      ),
    )
    .orderBy(asc(auditEvents.seq));

async function lastSeq(tx: DbExecutor): Promise<number> {
  const [row] = await tx.select({ seq: max(auditEvents.seq) }).from(auditEvents);
  return Number(row?.seq ?? 0);
}

describe("offsite copy", () => {
  it("is off without the variables and writes nothing", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeOffsiteDriver();
      const store = new MemoryOffsiteStore();
      const result = await runOffsiteCopy(tx, {
        driver,
        store: () => store,
        env: {},
      });
      expect(result).toEqual({ state: "off" });
      expect(store.puts).toBe(0);
      expect(await offsiteRows(tx)).toHaveLength(0);
    });
  });

  it("copies every file once, records the start and the complete backup, then only new files", async () => {
    await rolledBack(async (tx) => {
      const driver = new FakeOffsiteDriver();
      const store = new MemoryOffsiteStore();
      const options = { driver, store: () => store, env: ENV };
      const since = await lastSeq(tx);

      const first = await runOffsiteCopy(tx, options);
      expect(first).toMatchObject({ state: "ok", uploaded: 3, present: 0, completed: [BASE] });
      expect([...store.objects.keys()]).toEqual([
        `pg/${SYSTEM}/wal_005/000000010000000000000003.lz4.age`,
        `pg/${SYSTEM}/basebackups_005/${BASE}/tar_partitions/part_001.tar.lz4.age`,
        `pg/${SYSTEM}/basebackups_005/${BASE}_backup_stop_sentinel.json.age`,
      ]);
      const rows = await offsiteRows(tx);
      const location = `offsite:memory/test-bucket/pg/${SYSTEM}`;
      expect(rows.map((r) => [r.status, r.location])).toEqual([
        ["ok", location],
        ["ok", `${location}/basebackups_005/${BASE}`],
      ]);
      expect(rows[1].sizeBytes).toBe(encryptedSize(6_000_000) + encryptedSize(900));
      expect(JSON.stringify(rows)).not.toContain("secret");

      driver.files.push({ path: "wal_005/000000010000000000000004.lz4", size: 50_000 });
      const second = await runOffsiteCopy(tx, options);
      expect(second).toMatchObject({ uploaded: 1, present: 3, completed: [] });
      expect(store.puts).toBe(4);
      // Nothing new to say: no row, no message.
      expect(await offsiteRows(tx)).toHaveLength(2);
      expect(await queuedAlerts(tx)).toHaveLength(0);
      const entries = await journal(tx, since);
      expect(entries.map((e) => e.summary)).toEqual([
        expect.stringContaining("Копия бэкапов во внешнее хранилище работает"),
        expect.stringContaining(`Бэкап базы ${BASE} скопирован во внешнее хранилище`),
      ]);
    });
  });

  it("alerts the owner once when it fails, and once when it works again", async () => {
    await rolledBack(async (tx) => {
      const chat = await owner(tx);
      const driver = new FakeOffsiteDriver();
      const failing = { driver, store: () => new RefusingStore(), env: ENV };
      const since = await lastSeq(tx);

      await expect(runOffsiteCopy(tx, failing)).rejects.toThrow(/signature/);
      await expect(runOffsiteCopy(tx, failing)).rejects.toThrow(/signature/);
      expect(await queuedAlerts(tx)).toHaveLength(1);
      expect((await queuedAlerts(tx))[0].chatId).toBe(chat);
      expect((await queuedAlerts(tx))[0].text).toContain("не копируются во внешнее хранилище");
      let rows = await offsiteRows(tx);
      expect(rows.map((r) => r.status)).toEqual(["failed"]);
      expect(rows[0].error).toContain("Upload of wal_005/000000010000000000000003.lz4 failed");

      const store = new MemoryOffsiteStore();
      await runOffsiteCopy(tx, { ...failing, store: () => store });
      expect(await queuedAlerts(tx)).toHaveLength(2);
      expect((await queuedAlerts(tx))[1].text).toContain("снова работает");
      rows = await offsiteRows(tx);
      expect(rows.map((r) => r.status)).toEqual(["failed", "ok", "ok"]);
      const entries = await journal(tx, since);
      expect(entries).toHaveLength(3);
      expect(entries[0]).toMatchObject({ result: "error", errorCode: "OFFSITE_COPY_FAILED" });
      expect(entries[1].summary).toContain("снова работает");
    });
  });

  it("refuses half-set variables and a private key in BACKUP_AGE_RECIPIENT as a failure", async () => {
    await rolledBack(async (tx) => {
      const store = new MemoryOffsiteStore();
      const base = {
        driver: new FakeOffsiteDriver(),
        store: () => store as OffsiteStore,
      };
      await expect(runOffsiteCopy(tx, { ...base, env: { BACKUP_S3_BUCKET: "x" } })).rejects.toThrow(
        /BACKUP_S3_ENDPOINT/,
      );
      await expect(
        runOffsiteCopy(tx, {
          ...base,
          env: { ...ENV, BACKUP_AGE_RECIPIENT: `AGE-SECRET-KEY-1${"Q".repeat(58)}` },
        }),
      ).rejects.toThrow(/PRIVATE/);
      expect(store.puts).toBe(0);
      const rows = await offsiteRows(tx);
      expect(rows.map((r) => r.status)).toEqual(["failed"]);
      expect(rows[0].error).not.toContain("QQQQ");
    });
  });

  it("never overwrites a file that is offsite with other content, copies the rest and tells the owner", async () => {
    await rolledBack(async (tx) => {
      await owner(tx);
      const since = await lastSeq(tx);
      const store = new MemoryOffsiteStore();
      store.objects.set(`pg/${SYSTEM}/wal_005/000000010000000000000003.lz4.age`, Buffer.alloc(10));
      await expect(
        runOffsiteCopy(tx, {
          driver: new FakeOffsiteDriver(),
          store: () => store,
          env: ENV,
        }),
      ).rejects.toThrow(
        /1 file\(s\) with other content, not overwritten.*Everything else was copied \(2 file\(s\) now\)/,
      );
      expect(store.puts).toBe(2);
      const [alert] = await queuedAlerts(tx);
      expect(alert.text).toContain("всё остальное копируется");
      expect(alert.text).not.toContain("только на этом сервере");
      expect((await journal(tx, since)).at(-1)).toMatchObject({
        result: "error",
        errorCode: "OFFSITE_COPY_FAILED",
      });
      // The state stays «failed»: it is not «working again» while a file is not offsite.
      expect((await offsiteRows(tx)).map((r) => r.status).sort()).toEqual(["failed", "ok"]);
      expect(store.objects.get(`pg/${SYSTEM}/wal_005/000000010000000000000003.lz4.age`)).toHaveLength(10);
    });
  });
});
