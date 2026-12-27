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
  filesOffsiteKey,
  MemoryOffsiteStore,
  runFilesCopy,
  type DecryptSession,
  type FilesCopyOptions,
  type FilesCryptoDriver,
} from "@/server/backups";
import { appDatabaseUrl } from "../db/helpers";
import { setRowScope, systemScope } from "@/server/access/rows";

// B-36b part 3, docs/adr/0013-backups-offsite.md: the nightly encrypted copy of the file
// storage, on a real PostgreSQL as the app's own login. Every test runs in a transaction that is
// rolled back; age is a fake, both buckets are in memory and Telegram is the mock.

const pool = new pg.Pool({ connectionString: appDatabaseUrl(), max: 2 });
const appDb = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const BUCKET = "casa-prumo-files";
const OFFSITE_ENV = {
  BACKUP_S3_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
  BACKUP_S3_BUCKET: "casa-prumo-backups",
  BACKUP_S3_ACCESS_KEY_ID: "key-id",
  BACKUP_S3_SECRET_ACCESS_KEY: "secret",
  BACKUP_AGE_RECIPIENT: "age1l639uf2uvq7h6mfzth0krcgawpy4n3cq5ezk924wzwg6qgnuhp5qrul8rz",
};
const STORAGE_ENV = {
  S3_ENDPOINT: "http://127.0.0.1:8333",
  S3_BUCKET: BUCKET,
  S3_ACCESS_KEY_ID: "casaprumo",
  S3_SECRET_ACCESS_KEY: "storage-secret",
};
const ENV = { ...OFFSITE_ENV, ...STORAGE_ENV };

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

/** "Encryption" pads each file to its real age size. */
class FakeAge implements FilesCryptoDriver {
  encryptStream(input: Readable): Readable {
    return Readable.from(
      (async function* () {
        let size = 0;
        for await (const chunk of input) size += (chunk as Buffer).length;
        yield Buffer.alloc(encryptedSize(size));
      })(),
    );
  }
  async openDecrypt(): Promise<DecryptSession> {
    throw new Error("not used here");
  }
}

/** A bucket that refuses every upload, as with wrong keys. */
class RefusingStore extends MemoryOffsiteStore {
  async put(): Promise<void> {
    throw new Error("The request signature we calculated does not match the signature you provided");
  }
}

/** A storage whose listing is out of date: the file changed size after it was listed. */
class ChangedStorage extends MemoryOffsiteStore {
  async list(prefix: string): Promise<Map<string, number>> {
    const listed = await super.list(prefix);
    for (const [key, size] of listed) listed.set(key, size + 1);
    return listed;
  }
}

function storage(source = new MemoryOffsiteStore("memory/files")): MemoryOffsiteStore {
  source.objects.set("jobs/j1/before/p1.webp", Buffer.alloc(70_000, 1));
  source.objects.set("quotes/q1/f1.pdf", Buffer.alloc(3_000, 2));
  return source;
}

const filesRows = (tx: DbExecutor) =>
  tx.select().from(backupRuns).where(eq(backupRuns.kind, "files")).orderBy(asc(backupRuns.startedAt));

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

function options(
  source: MemoryOffsiteStore,
  store: MemoryOffsiteStore,
  env: Record<string, string> = ENV,
): FilesCopyOptions {
  return {
    driver: new FakeAge(),
    store: () => store,
    source: () => source,
    env,
  };
}

describe("file storage copy", () => {
  it("is off without the offsite variables or without file storage, and writes nothing", async () => {
    await rolledBack(async (tx) => {
      const store = new MemoryOffsiteStore();
      expect(await runFilesCopy(tx, options(storage(), store, STORAGE_ENV))).toEqual({
        state: "off",
        reason: "offsite",
      });
      expect(await runFilesCopy(tx, options(storage(), store, OFFSITE_ENV))).toEqual({
        state: "off",
        reason: "storage",
      });
      expect(store.puts).toBe(0);
      expect(await filesRows(tx)).toHaveLength(0);
    });
  });

  it("copies every file once, encrypted, then only new ones; one row per run", async () => {
    await rolledBack(async (tx) => {
      const source = storage();
      const store = new MemoryOffsiteStore();
      const since = await lastSeq(tx);

      const first = await runFilesCopy(tx, options(source, store));
      expect(first).toMatchObject({ state: "ok", uploaded: 2, present: 0 });
      expect([...store.objects.keys()]).toEqual([
        filesOffsiteKey(BUCKET, "jobs/j1/before/p1.webp"),
        filesOffsiteKey(BUCKET, "quotes/q1/f1.pdf"),
      ]);
      expect(store.objects.get(filesOffsiteKey(BUCKET, "quotes/q1/f1.pdf"))).toHaveLength(
        encryptedSize(3_000),
      );

      source.objects.set("jobs/j1/after/p2.webp", Buffer.alloc(50_000, 3));
      const second = await runFilesCopy(tx, options(source, store));
      expect(second).toMatchObject({ uploaded: 1, present: 2, bytes: encryptedSize(50_000) });
      const third = await runFilesCopy(tx, options(source, store));
      expect(third).toMatchObject({ uploaded: 0, present: 3, bytes: 0 });
      expect(store.puts).toBe(3);

      const rows = await filesRows(tx);
      expect(rows.map((r) => [r.status, r.location])).toEqual(
        Array(3).fill(["ok", `offsite:memory/test-bucket/files/${BUCKET}`]),
      );
      expect(rows[0].sizeBytes).toBe(encryptedSize(70_000) + encryptedSize(3_000));
      expect(JSON.stringify(rows)).not.toContain("secret");
      // A run that copied nothing says nothing in the journal.
      const entries = await journal(tx, since);
      expect(entries.map((e) => e.summary)).toEqual([
        expect.stringContaining("Файлы (фото, PDF) скопированы во внешнее хранилище (зашифрованы): 2 новых"),
        expect.stringContaining("1 новых"),
      ]);
    });
  });

  it("alerts the owners and records a failed upload; the next run copies what is missing", async () => {
    await rolledBack(async (tx) => {
      const chat = await owner(tx);
      const since = await lastSeq(tx);

      await expect(runFilesCopy(tx, options(storage(), new RefusingStore()))).rejects.toThrow(/signature/);
      expect(await queuedAlerts(tx)).toHaveLength(1);
      expect((await queuedAlerts(tx))[0].chatId).toBe(chat);
      expect((await queuedAlerts(tx))[0].text).toContain(
        "копия файлов (фото, PDF) во внешнее хранилище не удалась",
      );
      expect((await queuedAlerts(tx))[0].text).toContain("ещё не было");
      let rows = await filesRows(tx);
      expect(rows.map((r) => r.status)).toEqual(["failed"]);
      expect(rows[0].error).toContain("Upload of jobs/j1/before/p1.webp failed");
      expect(await journal(tx, since)).toEqual([
        expect.objectContaining({ result: "error", errorCode: "FILES_COPY_FAILED" }),
      ]);

      const store = new MemoryOffsiteStore();
      expect(await runFilesCopy(tx, options(storage(), store))).toMatchObject({ uploaded: 2 });
      rows = await filesRows(tx);
      expect(rows.map((r) => r.status)).toEqual(["failed", "ok"]);
    });
  });

  it("fails, without a partial copy, when a file changed after it was listed", async () => {
    await rolledBack(async (tx) => {
      const store = new MemoryOffsiteStore();
      await expect(
        runFilesCopy(tx, options(storage(new ChangedStorage("memory/files")), store)),
      ).rejects.toThrow(/Upload of jobs\/j1\/before\/p1.webp failed: .*expected/);
      expect(store.objects.size).toBe(0);
    });
  });

  it("never overwrites a copy of another size, and refuses half-set storage variables", async () => {
    await rolledBack(async (tx) => {
      const store = new MemoryOffsiteStore();
      store.objects.set(filesOffsiteKey(BUCKET, "quotes/q1/f1.pdf"), Buffer.alloc(10));
      await expect(runFilesCopy(tx, options(storage(), store))).rejects.toThrow(
        /another size, not overwritten/,
      );
      expect(store.puts).toBe(0);
      expect(store.objects.get(filesOffsiteKey(BUCKET, "quotes/q1/f1.pdf"))).toHaveLength(10);

      await expect(
        runFilesCopy(tx, options(storage(), store, { ...OFFSITE_ENV, S3_BUCKET: BUCKET })),
      ).rejects.toThrow(/half set up/);
      const rows = await filesRows(tx);
      expect(rows.map((r) => r.status)).toEqual(["failed", "failed"]);
      expect(JSON.stringify(rows)).not.toContain("storage-secret");
    });
  });
});
