import { randomUUID } from "node:crypto";
import { eq, ne, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { recordAuditEvent, type AuditContext, type DbExecutor } from "@/server/audit";
import { AccessDenied } from "@/server/access/errors";
import { journalFile } from "@/server/exports/journal";
import { dbRepositories } from "@/server/repositories/db";
import { loadJournal } from "@/server/repositories/db/journal";
import { databaseUrl } from "../db/helpers";

// B-39b on a real PostgreSQL: Reports → «Журнал и копии» reads one day of the journal and the
// backup runs, for the owner only. Each test seeds the demo set and rolls back; the entries are
// dated in 2031 (the clock is set there) so no other test's entries fall on these days.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());
afterEach(() => vi.useRealTimers());

const NOW = new Date("2031-03-12T15:00:00Z");

async function seeded(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await seedDemo(tx);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

async function owner(tx: DbExecutor) {
  const [row] = await tx
    .select({ id: schema.users.id, name: schema.users.name })
    .from(schema.users)
    .where(eq(schema.users.role, "owner"))
    .limit(1);
  return row!;
}

describe("Журнал и копии from the database (B-39b)", () => {
  it("shows one São Paulo day with names, labels and diff, and falls back to the newest day", async () => {
    await seeded(async (tx) => {
      const me = await owner(tx);
      const ctx: AuditContext = {
        actorType: "user",
        actorId: me.id,
        actorRole: "owner",
        channel: "web",
        requestId: randomUUID(),
      };
      // A day older than the 90-day list: its link and its CSV still show its entries.
      vi.setSystemTime(new Date("2030-11-10T15:05:00Z"));
      await recordAuditEvent(tx, ctx, {
        section: "orders",
        action: "update",
        summaryRu: "Старая запись",
        occurredAt: new Date("2030-11-10T15:00:00Z"),
      });
      vi.setSystemTime(NOW);
      // 10/03 at 23:30 São Paulo is already the 11th in UTC.
      for (const at of ["2031-03-10T12:00:00Z", "2031-03-11T02:30:00Z"])
        await recordAuditEvent(tx, ctx, {
          section: "orders",
          action: "update",
          entityType: "order",
          entityId: "151",
          summaryRu: `Тест журнала ${at}`,
          diff: { status: { before: "new_lead", after: "quote_sent" } },
          occurredAt: new Date(at),
        });
      await recordAuditEvent(
        tx,
        { ...ctx, actorType: "job", actorId: null, actorRole: null, channel: "schedule" },
        {
          section: "reports",
          action: "audit_chain_check",
          summaryRu: "Проверка цепочки",
          occurredAt: new Date("2031-03-11T03:20:00Z"),
        },
      );

      // Dated 23:59 on the 10th but written after the 11th began (a transaction across midnight):
      // the 11th's daily file holds it, so the 11th shows it and the 10th does not.
      await recordAuditEvent(tx, ctx, {
        section: "orders",
        action: "update",
        summaryRu: "Запись через полночь",
        occurredAt: new Date("2031-03-11T02:59:00Z"),
      });

      const day10 = await loadJournal(tx, "2031-03-10", NOW);
      expect(day10.day).toBe("2031-03-10");
      expect(day10.days.slice(0, 2)).toEqual(["2031-03-11", "2031-03-10"]);
      expect(day10.events.map((e) => e.details.ru)).toEqual([
        "Тест журнала 2031-03-10T12:00:00Z",
        "Тест журнала 2031-03-11T02:30:00Z",
      ]);
      expect(day10.events[0]).toMatchObject({
        actorName: { ru: me.name },
        actionLabel: { ru: "Изменение", "pt-BR": "Alteração" },
        entity: { type: "order", id: "151" },
        diff: [{ field: { ru: "status" }, before: { ru: "new_lead" }, after: { ru: "quote_sent" } }],
      });

      const fallback = await loadJournal(tx, "2031-02-01", NOW);
      expect(fallback.day).toBe("2031-03-11");
      expect(fallback.events.map((e) => e.details.ru)).toEqual(["Проверка цепочки", "Запись через полночь"]);
      expect(journalFile(fallback, "ru").rowCount).toBe(2);
      expect(fallback.events[0]).toMatchObject({
        actorName: { ru: "Система" },
        actionLabel: { ru: "Проверка журнала" },
      });

      const older = await loadJournal(tx, "2030-11-10", NOW);
      expect(older.day).toBe("2030-11-10");
      expect(older.days).toContain("2030-11-10");
      expect(journalFile(older, "ru").rowCount).toBe(1);
      expect(journalFile(older, "ru").content).toContain("Старая запись");

      // The day's CSV: a header and one line per entry, in the reader's language.
      const csv = journalFile(day10, "pt-BR");
      expect(csv.rowCount).toBe(2);
      expect(csv.content.trimEnd().split("\r\n")).toHaveLength(3);
      expect(csv.content).toContain("Alteração");
    });
  });

  it("feeds the backup cards: verified full copy, WAL healthy as of the last check, then failing", async () => {
    await seeded(async (tx) => {
      const at = (iso: string) => new Date(iso);
      await tx.insert(schema.backupRuns).values([
        {
          kind: "full",
          startedAt: at("2031-03-12T06:00:00Z"),
          finishedAt: at("2031-03-12T06:04:00Z"),
          status: "ok",
          sizeBytes: 5_000_000,
          location: "local:pg/basebackups_005/base_1",
        },
        {
          kind: "verify",
          startedAt: at("2031-03-12T06:40:00Z"),
          finishedAt: at("2031-03-12T06:41:00Z"),
          status: "ok",
        },
        {
          kind: "offsite",
          startedAt: at("2031-03-12T06:10:00Z"),
          finishedAt: at("2031-03-12T06:11:00Z"),
          status: "ok",
          location: "offsite:bucket/pg",
        },
        {
          kind: "wal",
          startedAt: at("2031-03-01T10:00:00Z"),
          finishedAt: at("2031-03-01T10:00:00Z"),
          status: "ok",
        },
      ]);
      await tx.insert(schema.jobRuns).values({
        job: "backup_wal_check",
        startedAt: at("2031-03-12T14:55:00Z"),
        finishedAt: at("2031-03-12T14:55:01Z"),
        status: "ok",
      });

      const { runs } = await loadJournal(tx, null, NOW);
      expect(runs.find((r) => r.kind === "full")).toMatchObject({
        status: "ok",
        checksumOk: true,
        location: "primary",
      });
      expect(runs.find((r) => r.kind === "offsite")).toMatchObject({ location: "offsite" });
      expect(runs.find((r) => r.id === "wal-check")).toMatchObject({
        kind: "wal",
        status: "ok",
        finishedAt: "2031-03-12T14:55:01.000Z",
      });

      await tx.insert(schema.backupRuns).values({
        kind: "wal",
        startedAt: at("2031-03-12T12:00:00Z"),
        finishedAt: at("2031-03-12T12:00:00Z"),
        status: "failed",
        error: "WAL_STUCK",
      });
      const failing = (await loadJournal(tx, null, NOW)).runs;
      expect(failing.some((r) => r.id === "wal-check")).toBe(false);
      expect(failing.filter((r) => r.kind === "wal").map((r) => r.status)).toEqual(["failed", "ok"]);
    });
  });

  it("is the owner's alone", async () => {
    await seeded(async (tx) => {
      const [other] = await tx
        .select({ id: schema.users.id, role: schema.users.role })
        .from(schema.users)
        .where(ne(schema.users.role, "owner"))
        .limit(1);
      const repos = dbRepositories(tx, { role: other!.role, personId: other!.id });
      await expect(repos.reports.journal("2031-03-10")).rejects.toBeInstanceOf(AccessDenied);
      const me = await owner(tx);
      const mine = await dbRepositories(tx, { role: "owner", personId: me.id }).reports.journal(null);
      expect(mine.source).toBe("db");
    });
  });
});
