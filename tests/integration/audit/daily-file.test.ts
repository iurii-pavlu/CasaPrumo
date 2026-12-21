import { gunzipSync, gzipSync } from "node:zlib";
import { and, eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { recordAuditEvent, systemContext, type DbExecutor } from "@/server/audit";
import {
  journalDayEntries,
  journalFileCsv,
  journalFileKeys,
  journalJsonl,
  writeMissingJournalFiles,
} from "@/server/audit/daily-file";
import { MemoryFileStorage } from "@/server/files/storage";
import { auditDailyExportJob } from "@/server/jobs/journal-file";
import type { Database } from "@/db/client";
import { databaseUrl } from "../db/helpers";

// B-39a, docs/BACKEND.md §8.3, on a real PostgreSQL as the worker (the table owner). Every test
// runs in a transaction that is rolled back; the entries are dated in 2031 so no other test's
// entries fall on these days.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());
afterEach(() => vi.useRealTimers());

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

const ctx = () => systemContext("job");
// 10/03/2031 São Paulo: just after midnight, noon and just before midnight (02:59 UTC on the 11th).
const DAY1 = ["2031-03-10T03:30:00Z", "2031-03-10T15:00:00Z", "2031-03-11T02:59:00Z"];
const DAY2 = ["2031-03-11T12:00:00Z"];
const TODAY = "2031-03-12T13:00:00Z";
const NOW = new Date("2031-03-12T15:00:00Z");

/** The journal takes entries dated at most a week back, so the clock is set to 12/03/2031. */
async function seed(tx: DbExecutor) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const at of [...DAY1, ...DAY2, TODAY])
    await recordAuditEvent(tx, ctx(), {
      section: "orders",
      action: "update",
      entityType: "order",
      entityId: "142",
      summaryRu: `Тестовая запись ${at}, клиент +55 47 99876-5432`,
      diff: { status: ["new_lead", "quote_sent"] },
      occurredAt: new Date(at),
    });
}

const jsonlLines = (storage: MemoryFileStorage, day: string) =>
  gunzipSync(storage.files.get(journalFileKeys(day).jsonl)!.body)
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

async function fileEntries(tx: DbExecutor, day: string) {
  return tx
    .select()
    .from(schema.auditEvents)
    .where(and(eq(schema.auditEvents.entityType, "journal_file"), eq(schema.auditEvents.entityId, day)))
    .orderBy(schema.auditEvents.seq);
}

describe("daily journal file (B-39a)", () => {
  it("writes every past day by São Paulo time, chain order and hashes intact, once", async () => {
    await rolledBack(async (tx) => {
      await seed(tx);
      const storage = new MemoryFileStorage();
      const outcomes = await writeMissingJournalFiles(tx, storage, ctx(), NOW);
      expect(outcomes.filter((o) => o.day.startsWith("2031"))).toEqual([
        { day: "2031-03-10", status: "written", entries: 3 },
        { day: "2031-03-11", status: "written", entries: 1 },
      ]);

      const lines = jsonlLines(storage, "2031-03-10");
      const { rows } = await tx.execute<{ seq: number; hash: string; prev_hash: string | null }>(sql`
        select seq::int as seq, hash, prev_hash from audit_events
         where occurred_at in (${sql.join(
           DAY1.map((d) => sql`${d}::timestamptz`),
           sql`, `,
         )}) order by seq`);
      expect(lines.map((l) => [l.seq, l.hash, l.prev_hash])).toEqual(
        rows.map((r) => [r.seq, r.hash, r.prev_hash]),
      );
      expect(lines[2].local_time).toBe("2031-03-10T23:59:00.000");
      // Masked at write, so masked in the file too.
      expect(JSON.stringify(lines)).not.toContain("99876-5432");
      expect(lines[0].diff).toEqual({ status: ["new_lead", "quote_sent"] });

      const csv = new TextDecoder().decode(storage.files.get(journalFileKeys("2031-03-10").csv)!.body);
      expect(csv.trimEnd().split("\r\n")).toHaveLength(4);
      expect(storage.files.get(journalFileKeys("2031-03-10").csv)!.contentType).toBe(
        "text/csv; charset=utf-8",
      );
      expect([...storage.files.keys()].some((k) => k.includes("2031-03-12"))).toBe(false);

      const [entry] = await fileEntries(tx, "2031-03-10");
      expect(entry).toMatchObject({ section: "reports", action: "export", result: "ok", actorType: "job" });
      expect(entry.summaryRu).toBe("Файл журнала за 10/03/2031 сохранён в хранилище: 3 записи");
      expect(entry.diff).toMatchObject({ entries: 3, last_hash: lines[2].hash });

      // The next night has nothing left for these days.
      const again = await writeMissingJournalFiles(tx, storage, ctx(), NOW);
      expect(again.filter((o) => o.day.startsWith("2031"))).toEqual([]);
    });
  });

  it("confirms files already written without a record, and never replaces a different one", async () => {
    await rolledBack(async (tx) => {
      await seed(tx);
      const storage = new MemoryFileStorage();
      const entries = await journalDayEntries(tx, "2031-03-10");
      const keys = journalFileKeys("2031-03-10");
      await storage.put(keys.jsonl, gzipSync(journalJsonl(entries)), "application/gzip");
      await storage.put(
        keys.csv,
        new TextEncoder().encode(journalFileCsv(entries)),
        "text/csv; charset=utf-8",
      );
      const forged = gzipSync('{"seq":1}\n');
      await storage.put(journalFileKeys("2031-03-11").jsonl, forged, "application/gzip");

      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const outcomes = await writeMissingJournalFiles(tx, storage, ctx(), NOW);
      expect(outcomes.filter((o) => o.day.startsWith("2031"))).toEqual([
        { day: "2031-03-10", status: "confirmed", entries: 3 },
        { day: "2031-03-11", status: "differs", entries: 1 },
      ]);
      expect(storage.files.get(journalFileKeys("2031-03-11").jsonl)!.body).toEqual(Uint8Array.from(forged));
      expect(storage.files.has(journalFileKeys("2031-03-11").csv)).toBe(false);
      const [differs] = await fileEntries(tx, "2031-03-11");
      expect(differs).toMatchObject({ result: "error", errorCode: "JOURNAL_FILE_DIFFERS" });
      expect(log).toHaveBeenCalled();

      // Reported once (the job alerts the owner): the next night does not raise it again.
      const again = await writeMissingJournalFiles(tx, storage, ctx(), NOW);
      expect(again.filter((o) => o.day.startsWith("2031"))).toEqual([]);
      expect(await fileEntries(tx, "2031-03-11")).toHaveLength(1);
      log.mockRestore();
    });
  });

  it("puts an entry committed after its day's file into the next file, so the files stay contiguous", async () => {
    await rolledBack(async (tx) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const record = (at: string, text: string) =>
        recordAuditEvent(tx, ctx(), {
          section: "orders",
          action: "update",
          entityType: "order",
          entityId: "142",
          summaryRu: text,
          occurredAt: new Date(at),
        });
      const storage = new MemoryFileStorage();

      // 11/03 00:10 São Paulo: the night run writes 10/03.
      vi.setSystemTime(new Date("2031-03-11T03:10:00Z"));
      for (const at of DAY1) await record(at, `Запись ${at}`);
      expect(
        (await writeMissingJournalFiles(tx, storage, ctx())).filter((o) => o.day.startsWith("2031")),
      ).toEqual([{ day: "2031-03-10", status: "written", entries: 3 }]);

      // Work that started at 23:59 on 10/03 commits after that file was written: dated 10/03.
      vi.setSystemTime(new Date("2031-03-11T12:05:00Z"));
      await record("2031-03-11T02:59:30Z", "Поздняя запись");
      await record("2031-03-11T12:00:00Z", "Запись 11/03");

      vi.setSystemTime(NOW);
      const outcomes = await writeMissingJournalFiles(tx, storage, ctx());
      expect(outcomes.filter((o) => o.day.startsWith("2031"))).toEqual([
        { day: "2031-03-11", status: "written", entries: 3 },
      ]);
      const first = jsonlLines(storage, "2031-03-10");
      const second = jsonlLines(storage, "2031-03-11");
      expect(second.map((l) => l.summary_ru)).toEqual([
        "Файл журнала за 10/03/2031 сохранён в хранилище: 3 записи",
        "Поздняя запись",
        "Запись 11/03",
      ]);
      expect(second[0].prev_hash).toBe(first.at(-1).hash);
      for (const [i, line] of second.entries()) if (i > 0) expect(line.prev_hash).toBe(second[i - 1].hash);
    });
  });

  it("treats a stored file that is not gzip as different instead of failing every night", async () => {
    await rolledBack(async (tx) => {
      await seed(tx);
      const storage = new MemoryFileStorage();
      await storage.put(
        journalFileKeys("2031-03-10").jsonl,
        new TextEncoder().encode("garbage"),
        "application/gzip",
      );
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const outcomes = await writeMissingJournalFiles(tx, storage, ctx(), NOW);
      expect(outcomes.filter((o) => o.day.startsWith("2031"))).toEqual([
        { day: "2031-03-10", status: "differs", entries: 3 },
        { day: "2031-03-11", status: "written", entries: 1 },
      ]);
      log.mockRestore();
    });
  });

  it("the job alerts the owner once when a stored file differs", async () => {
    await rolledBack(async (tx) => {
      await seed(tx);
      const storage = new MemoryFileStorage();
      await storage.put(journalFileKeys("2031-03-11").jsonl, gzipSync('{"seq":1}\n'), "application/gzip");
      const alerts: string[] = [];
      const job = auditDailyExportJob(
        () => storage,
        (day) => {
          alerts.push(day);
        },
      );
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const run = () =>
        job.run({
          db: tx as unknown as Database,
          data: {},
          attempt: 1,
          signal: new AbortController().signal,
        });
      await run();
      await run();
      expect(alerts.filter((d) => d.startsWith("2031"))).toEqual(["2031-03-11"]);
      log.mockRestore();
      err.mockRestore();
    });
  });

  it("the job writes nothing without the file storage and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const job = auditDailyExportJob(() => null);
    expect(job.schedule).toBe("10 0 * * *");
    await job.run({
      db: db as unknown as Database,
      data: {},
      attempt: 1,
      signal: new AbortController().signal,
    });
    expect(warn.mock.calls[0][0]).toContain("file storage is not set up");
    warn.mockRestore();
  });
});
