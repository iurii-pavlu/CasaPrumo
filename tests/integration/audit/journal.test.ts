import { randomBytes } from "node:crypto";
import { eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import {
  AuditError,
  auditContextFromRequest,
  auditedExport,
  diffOf,
  recordAuditEvent,
  REMOVED,
  runAuditChainCheck,
  systemContext,
  verifyAuditChain,
  withAudit,
  type AuditContext,
  type DbExecutor,
} from "@/server/audit";
import { hashRow } from "@/server/audit/hash";
import { assertAppRole } from "@/server/db";
import { auditChainCheckJob } from "@/server/jobs/audit-chain-check";
import type { Database } from "@/db/client";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";
import { setRowScope, systemScope } from "@/server/access/rows";

// B-03, docs/BACKEND.md §3 invariant 7 and §8.1, on a real PostgreSQL, as the app's own login.
// Every test runs in a transaction that is rolled back, except the concurrency test, which
// uses a scratch database it drops afterwards (the journal cannot be emptied, by design).

const appPool = new pg.Pool({ connectionString: appDatabaseUrl(), max: 4 });
const ownerPool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const appDb = drizzle({ client: appPool, schema });
const ownerDb = drizzle({ client: ownerPool, schema });
afterAll(async () => {
  await appPool.end();
  await ownerPool.end();
});

/** Runs `fn` in a transaction that is always rolled back. */
async function rolledBack(db: DbExecutor, fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

/** The PostgreSQL error code of `statement`, run in a savepoint so the transaction goes on; null if it worked. */
async function errorCodeIn(tx: DbExecutor, statement: string): Promise<string | null> {
  try {
    await tx.transaction((inner) => inner.execute(sql.raw(statement)));
    return null;
  } catch (error) {
    const { code, cause } = error as { code?: string; cause?: { code?: string } };
    return cause?.code ?? code ?? "unknown";
  }
}

const OWNER_ID = "01940000-0000-7000-8000-0000000000aa";

const ownerRequest = (): AuditContext =>
  auditContextFromRequest(
    new Headers({
      "x-forwarded-for": "198.51.100.9, 203.0.113.7",
      "user-agent": "Mozilla/5.0 (iPhone)",
      "x-request-id": "req-b03-test",
    }),
    { actorType: "user", actorId: OWNER_ID, actorRole: "owner" },
  );

const journalRows = (tx: DbExecutor) => tx.select().from(schema.auditEvents).orderBy(schema.auditEvents.seq);

describe("the app's database login", () => {
  it("passes the least-privilege check; the table owner does not", async () => {
    await expect(assertAppRole(appDb)).resolves.toBeUndefined();
    await expect(assertAppRole(ownerDb)).rejects.toThrow(/must not connect/);
  });

  it("refuses a login whose sessions start with a row scope already set (B-11)", async () => {
    const preset = new pg.Pool({
      connectionString: appDatabaseUrl(),
      max: 1,
      options: "-c casaprumo.scope_role=owner",
    });
    try {
      await expect(assertAppRole(drizzle({ client: preset, schema }))).rejects.toThrow(
        /row scope already set/,
      );
    } finally {
      await preset.end();
    }
  });

  it.each([
    ["UPDATE", "update audit_events set summary_ru = 'изменено'"],
    ["DELETE", "delete from audit_events"],
    ["TRUNCATE", "truncate audit_events"],
  ])("cannot %s the journal, even an entry it just wrote", (_, statement) =>
    rolledBack(appDb, async (tx) => {
      await recordAuditEvent(tx, ownerRequest(), {
        section: "settings",
        action: "update",
        summaryRu: "Тест",
      });
      expect(await errorCodeIn(tx, statement)).toBe("42501");
    }),
  );
});

describe("withAudit", () => {
  it("commits the change and its entry together, with who, where and the hash", () =>
    rolledBack(appDb, async (tx) => {
      const before = await journalRows(tx);
      const setting = await withAudit(tx, ownerRequest(), async (inner, audit) => {
        // `settings` is the sample table: the write is marked as the server's (S5b).
        await setRowScope(inner, systemScope);
        const [row] = await inner
          .insert(schema.settings)
          .values({ key: "quote.validity_days", value: 7 })
          .returning();
        audit.record({
          section: "settings",
          action: "create",
          entityType: "setting",
          entityId: row.key,
          summaryRu: "Iurii задал срок действия сметы: 7 дней",
          diff: diffOf(null, { key: row.key, value: row.value }),
        });
        return row;
      });

      const rows = await journalRows(tx);
      expect(rows).toHaveLength(before.length + 1);
      const entry = rows.at(-1)!;
      expect(entry).toMatchObject({
        actorType: "user",
        actorId: OWNER_ID,
        actorRole: "owner",
        section: "settings",
        action: "create",
        entityType: "setting",
        entityId: setting.key,
        channel: "web",
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        ip: "203.0.113.7",
        userAgent: "Mozilla/5.0 (iPhone)",
        result: "ok",
        errorCode: null,
        prevHash: before.at(-1)?.hash ?? null,
        diff: { key: { after: "quote.validity_days" }, value: { after: 7 } },
      });
      expect(entry.localTime).toBeInstanceOf(Date);
      expect(hashRow(entry.prevHash, entry)).toBe(entry.hash);
      expect(await verifyAuditChain(tx)).toMatchObject({ ok: true, headHash: entry.hash });
    }));

  it("writes neither the change nor the entry when the work fails", () =>
    rolledBack(appDb, async (tx) => {
      const before = (await journalRows(tx)).length;
      await expect(
        withAudit(tx, ownerRequest(), async (inner, audit) => {
          await setRowScope(inner, systemScope);
          await inner.insert(schema.settings).values({ key: "b03.rollback", value: 1 });
          audit.record({ section: "settings", action: "create", summaryRu: "Не будет записано" });
          throw new Error("validation failed");
        }),
      ).rejects.toThrow("validation failed");
      expect(await journalRows(tx)).toHaveLength(before);
      expect(await tx.select().from(schema.settings).where(eq(schema.settings.key, "b03.rollback"))).toEqual(
        [],
      );
    }));

  it("refuses work that records no entry, and commits nothing", () =>
    rolledBack(appDb, async (tx) => {
      await expect(
        withAudit(tx, ownerRequest(), async (inner) => {
          await setRowScope(inner, systemScope);
          await inner.insert(schema.settings).values({ key: "b03.silent", value: 1 });
        }),
      ).rejects.toThrow(/recorded no journal entry/);
      expect(await tx.select().from(schema.settings).where(eq(schema.settings.key, "b03.silent"))).toEqual(
        [],
      );
    }));

  it("masks phones and CPF and removes secrets before anything is stored", () =>
    rolledBack(appDb, async (tx) => {
      await withAudit(tx, ownerRequest(), async (_, audit) =>
        audit.record({
          section: "orders",
          action: "update",
          entityType: "client",
          entityId: "c-ana",
          summaryRu: "Iurii изменил телефон Ana Ribeiro (CPF 123.456.789-09): +55 47 99999-0000",
          diff: {
            phoneE164: { before: "+5547999990000", after: "+5547988881111" },
            password: { before: "old-secret-pass", after: "new-secret-pass" },
            notes: { after: "ligar no 47 97777-2222" },
          },
        }),
      );
      const entry = (await journalRows(tx)).at(-1)!;
      const stored = JSON.stringify(entry);
      for (const secret of [
        "99999-0000",
        "5547999990000",
        "988881111",
        "123.456.789-09",
        "secret-pass",
        "97777",
      ])
        expect(stored).not.toContain(secret);
      expect(entry.summaryRu).toContain("•••.456.789-••");
      expect(entry.diff).toMatchObject({
        phoneE164: { before: "+55•••••••0000", after: "+55•••••••1111" },
        password: REMOVED,
      });
    }));
});

describe("recordAuditEvent", () => {
  it("writes a refused sign-in on its own, as an error with its code", () =>
    rolledBack(appDb, async (tx) => {
      await recordAuditEvent(
        tx,
        auditContextFromRequest(new Headers({ "x-forwarded-for": "not-an-ip" }), {
          actorType: "user",
          actorId: null,
        }),
        {
          section: "auth",
          action: "login_failed",
          summaryRu: "Неудачный вход: неверный пароль",
          result: "error",
          errorCode: "BAD_PASSWORD",
        },
      );
      const entry = (await journalRows(tx)).at(-1)!;
      expect(entry).toMatchObject({
        action: "login_failed",
        result: "error",
        errorCode: "BAD_PASSWORD",
        ip: null,
      });
      expect(entry.requestId).toMatch(/^[0-9a-f-]{36}$/);
    }));

  it("refuses an error without a code before touching the database", async () =>
    expect(
      recordAuditEvent(appDb, systemContext("job"), {
        section: "reports",
        action: "backup",
        summaryRu: "x",
        result: "error",
      }),
    ).rejects.toThrow(/error code/));
});

describe("auditedExport", () => {
  it("returns the file only with its export entry: format, rows, filters", () =>
    rolledBack(appDb, async (tx) => {
      const file = await auditedExport(
        tx,
        ownerRequest(),
        {
          section: "finance",
          entityType: "ledger",
          fileName: "lancamentos-2026-12.csv",
          format: "csv",
          filters: { month: "2026-12", city: "BLU" },
        },
        async () => ({ content: "data;valor\r\n", rowCount: 12 }),
      );
      expect(file.rowCount).toBe(12);
      const entry = (await journalRows(tx)).at(-1)!;
      expect(entry).toMatchObject({
        section: "finance",
        action: "export",
        entityType: "ledger",
        entityId: "lancamentos-2026-12.csv",
        summaryRu: "Экспорт CSV «lancamentos-2026-12.csv»: 12 строк",
        diff: { after: { format: "csv", rows: 12, filters: { month: "2026-12", city: "BLU" } } },
      });
    }));

  it("writes no entry when the file cannot be built", () =>
    rolledBack(appDb, async (tx) => {
      const before = (await journalRows(tx)).length;
      await expect(
        auditedExport(
          tx,
          ownerRequest(),
          { section: "reports", entityType: "audit_journal", fileName: "journal.csv", format: "csv" },
          async () => {
            throw new Error("query failed");
          },
        ),
      ).rejects.toThrow("query failed");
      expect(await journalRows(tx)).toHaveLength(before);
    }));
});

describe("hardening from the B-03 review", () => {
  it("keeps the chain intact when a long summary is cut next to an emoji", () =>
    rolledBack(appDb, async (tx) => {
      await recordAuditEvent(tx, ownerRequest(), {
        section: "orders",
        action: "update",
        summaryRu: `${"а".repeat(1999)}😀 конец`,
      });
      const entry = (await journalRows(tx)).at(-1)!;
      expect(entry.summaryRu).toBe("а".repeat(1999));
      expect(await verifyAuditChain(tx)).toMatchObject({ ok: true });
    }));

  it("refuses a diff that is not an object or an array", () =>
    rolledBack(appDb, async (tx) => {
      await expect(
        recordAuditEvent(tx, ownerRequest(), {
          section: "orders",
          action: "update",
          summaryRu: "Тест",
          diff: '{"a":1}',
        }),
      ).rejects.toThrow(AuditError);
    }));

  it("masks a phone used as the entity id", () =>
    rolledBack(appDb, async (tx) => {
      await recordAuditEvent(tx, ownerRequest(), {
        section: "orders",
        action: "create",
        entityType: "lead",
        entityId: "+5547999990000",
        summaryRu: "Новый лид из WhatsApp",
      });
      expect((await journalRows(tx)).at(-1)!.entityId).toBe("+55•••••••0000");
    }));

  it("refuses to append under REPEATABLE READ, where the chain head could be stale", async () => {
    await expect(
      appDb.transaction(
        (tx) =>
          recordAuditEvent(tx, ownerRequest(), { section: "orders", action: "update", summaryRu: "Тест" }),
        { isolationLevel: "repeatable read" },
      ),
    ).rejects.toThrow(/READ COMMITTED/);
  });

  it("refuses record() once the work has finished", () =>
    rolledBack(appDb, async (tx) => {
      let late: (() => void) | undefined;
      await withAudit(tx, ownerRequest(), async (_inner, audit) => {
        audit.record({ section: "orders", action: "update", summaryRu: "Тест" });
        late = () => audit.record({ section: "orders", action: "update", summaryRu: "Поздно" });
      });
      expect(late).toThrow(/after the work had finished/);
    }));

  it("trusts only the proxy's X-Forwarded-For entry, never X-Real-IP or a zone id", () => {
    const context = (headers: Record<string, string>) =>
      auditContextFromRequest(new Headers(headers), { actorType: "user", actorId: OWNER_ID });
    expect(context({ "x-real-ip": "203.0.113.7" }).ip).toBeNull();
    expect(context({ "x-forwarded-for": "fe80::1%eth0" }).ip).toBeNull();
    expect(context({ "x-forwarded-for": "10.0.0.1, ::ffff:203.0.113.7" }).ip).toBe("203.0.113.7");
  });

  it("refuses to run when the append-only triggers are off", () =>
    rolledBack(ownerDb, async (tx) => {
      await tx.execute(sql`alter table audit_events disable trigger audit_events_no_truncate`);
      await expect(assertAppRole(tx)).rejects.toThrow(/triggers off/);
    }));
});

describe("the nightly chain check", () => {
  async function threeEntries(tx: DbExecutor) {
    for (const n of [1, 2, 3])
      await recordAuditEvent(tx, ownerRequest(), {
        section: "orders",
        action: "update",
        summaryRu: `Запись ${n}`,
      });
    return journalRows(tx);
  }

  it("finds an intact chain and journals the result", () =>
    rolledBack(appDb, async (tx) => {
      const rows = await threeEntries(tx);
      const check = await runAuditChainCheck(tx, systemContext("job"));
      expect(check).toEqual({
        ok: true,
        rows: rows.length,
        headSeq: rows.at(-1)!.seq,
        headHash: rows.at(-1)!.hash,
      });
      const entry = (await journalRows(tx)).at(-1)!;
      expect(entry).toMatchObject({
        actorType: "job",
        channel: "schedule",
        action: "audit_chain_check",
        result: "ok",
      });
    }));

  // Rewriting needs the owner with the guard trigger off: exactly what an attacker with
  // database admin rights would do, and what the check must catch.
  it("catches a rewritten entry", () =>
    rolledBack(ownerDb, async (tx) => {
      const rows = await threeEntries(tx);
      await tx.execute(sql`alter table audit_events disable trigger audit_events_no_update_delete`);
      await tx.execute(sql`update audit_events set summary_ru = 'Подменено' where id = ${rows.at(-2)!.id}`);
      const check = await verifyAuditChain(tx, 2);
      expect(check).toMatchObject({ ok: false, brokenAt: { id: rows.at(-2)!.id, reason: "hash_mismatch" } });

      const result = await runAuditChainCheck(tx, systemContext("job"));
      expect(result.ok).toBe(false);
      const entry = (await journalRows(tx)).at(-1)!;
      expect(entry).toMatchObject({ result: "error", errorCode: "AUDIT_CHAIN_BROKEN" });
      expect(entry.summaryRu).toContain(`№${rows.at(-2)!.seq}`);
    }));

  it("runs as the nightly worker job and alerts on a break without failing the run", () =>
    rolledBack(ownerDb, async (tx) => {
      const rows = await threeEntries(tx);
      const breaks: { seq: number; reason: string }[] = [];
      const job = auditChainCheckJob((brokenAt) => void breaks.push(brokenAt));
      const run = (db: DbExecutor) =>
        job.run({ db: db as Database, data: {}, attempt: 1, signal: new AbortController().signal });

      await run(tx);
      expect(breaks).toEqual([]);
      expect((await journalRows(tx)).at(-1)).toMatchObject({ action: "audit_chain_check", result: "ok" });

      await tx.execute(sql`alter table audit_events disable trigger audit_events_no_update_delete`);
      await tx.execute(sql`update audit_events set summary_ru = 'Подменено' where id = ${rows.at(-2)!.id}`);
      await expect(run(tx)).resolves.toBeUndefined();
      expect(breaks).toEqual([expect.objectContaining({ seq: rows.at(-2)!.seq, reason: "hash_mismatch" })]);
    }));

  it("catches a removed entry", () =>
    rolledBack(ownerDb, async (tx) => {
      const rows = await threeEntries(tx);
      await tx.execute(sql`alter table audit_events disable trigger audit_events_no_update_delete`);
      await tx.execute(sql`delete from audit_events where id = ${rows.at(-2)!.id}`);
      expect(await verifyAuditChain(tx)).toMatchObject({
        ok: false,
        brokenAt: { id: rows.at(-1)!.id, reason: "prev_hash_mismatch" },
      });
    }));
});

describe("concurrent appends", () => {
  const name = `casaprumo_b03_${randomBytes(4).toString("hex")}`;
  const scratchUrl = (base: string) => {
    const url = new URL(base);
    url.pathname = `/${name}`;
    return url.toString();
  };
  let scratchOwner: pg.Pool;
  let scratchApp: pg.Pool;

  beforeAll(async () => {
    await ownerPool.query(`create database ${name}`);
    scratchOwner = new pg.Pool({ connectionString: scratchUrl(databaseUrl()), max: 1 });
    // The drop at the end ends any idle connection left; that is expected.
    scratchOwner.on("error", () => {});
    await migrate(drizzle({ client: scratchOwner }), { migrationsFolder: "drizzle" });
    scratchApp = new pg.Pool({ connectionString: scratchUrl(appDatabaseUrl()), max: 8 });
    scratchApp.on("error", () => {});
  });

  afterAll(async () => {
    await scratchApp?.end();
    await scratchOwner?.end();
    await ownerPool.query(`drop database if exists ${name} with (force)`);
  });

  it("keep one unbroken chain when many requests write at once", async () => {
    const db = drizzle({ client: scratchApp, schema });
    await Promise.all(
      Array.from({ length: 40 }, (_, n) =>
        n % 2 === 0
          ? recordAuditEvent(db, ownerRequest(), {
              section: "jobs",
              action: "update",
              summaryRu: `Параллельно ${n}`,
            })
          : withAudit(db, ownerRequest(), async (tx, audit) => {
              await setRowScope(tx, systemScope);
              await tx.insert(schema.settings).values({ key: `b03.parallel.${n}`, value: n });
              audit.record({ section: "settings", action: "create", summaryRu: `Параллельно ${n}` });
              audit.record({ section: "settings", action: "update", summaryRu: `Параллельно ${n}, вторая` });
            }),
      ),
    );
    expect(await verifyAuditChain(db, 7)).toMatchObject({ ok: true, rows: 60 });
  });
});
