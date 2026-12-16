import { and, eq, ne, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { auditContextFromRequest, withAudit, type DbExecutor } from "@/server/audit";
import {
  loadOpeningCash,
  OpeningCashError,
  saveOpeningCash,
  type OpeningCashRequest,
} from "@/server/finance";
import type { OpeningCashValue } from "@/features/finance/opening-cash";
import { loadFinanceData } from "@/server/repositories/db/finance";
import { OPENING_CASH_KEY } from "@/server/repositories/db/finance-settings";
import { databaseUrl } from "../db/helpers";

// B-06d on a real PostgreSQL: the owner sets the opening cash once; a later
// change is a confirmed correction with a reason. Each save adds the next
// version of `finance.opening_cash` and one journal entry; a refused save
// leaves neither.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

async function seeded(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await seedDemo(tx);
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

async function personOf(tx: DbExecutor, role: "owner" | "other") {
  const [row] = await tx
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(
      and(
        role === "owner" ? eq(schema.users.role, "owner") : ne(schema.users.role, "owner"),
        eq(schema.users.status, "active"),
      ),
    )
    .limit(1);
  return row!.id;
}

const save = (tx: DbExecutor, actorId: string, request: OpeningCashRequest, at: Date) =>
  withAudit(
    tx,
    auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
      actorType: "user",
      actorId,
      actorRole: "owner",
    }),
    (inner, audit) => saveOpeningCash(inner, audit, actorId, request, at),
  );

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    return error instanceof OpeningCashError ? error.code : String(error);
  }
};

const entries = (tx: DbExecutor) =>
  tx
    .select()
    .from(schema.auditEvents)
    .where(and(eq(schema.auditEvents.section, "finance"), eq(schema.auditEvents.entityId, OPENING_CASH_KEY)));

const at = new Date("2026-12-08T12:00:00Z");
const set = (amount: string, on: string): OpeningCashRequest => ({
  mode: "set",
  draft: { amount, on, reason: "" },
  confirmed: true,
  expected: null,
});
const correct = (
  expected: OpeningCashValue | null,
  amount: string,
  on: string,
  reason: string,
  confirmed = true,
): OpeningCashRequest => ({
  mode: "correct",
  draft: { amount, on, reason },
  confirmed,
  expected,
});

describe("opening cash", () => {
  it("set it once when none is stored, journalled, and Finance counts from it", () =>
    seeded(async (tx) => {
      await tx.delete(schema.settings).where(eq(schema.settings.key, OPENING_CASH_KEY));
      const owner = await personOf(tx, "owner");
      const before = (await entries(tx)).length;
      expect((await loadFinanceData(tx, at)).calendar.openingCash.stored).toBe(false);

      const saved = await save(tx, owner, set("R$ 5.000,50", "2026-11-26"), at);
      expect(saved).toEqual({ before: null, after: { cents: 500_050, on: "2026-11-26" } });
      expect(await loadOpeningCash(tx, at)).toEqual({ cents: 500_050, on: "2026-11-26" });
      expect((await loadFinanceData(tx, at)).calendar.openingCash).toEqual({
        cents: 500_050,
        on: "2026-11-26",
        stored: true,
      });

      const rows = await tx.select().from(schema.settings).where(eq(schema.settings.key, OPENING_CASH_KEY));
      expect(rows.map((r) => ({ version: r.version, by: r.createdBy }))).toEqual([{ version: 1, by: owner }]);
      const journal = await entries(tx);
      expect(journal).toHaveLength(before + 1);
      const entry = journal.at(-1)!;
      expect(entry.action).toBe("create");
      expect(entry.actorId).toBe(owner);
      expect(entry.summaryRu).toBe("Начальная касса задана: R$ 5.000,50 на 26.11.2026");

      // A second «set» is refused: the next change is a correction.
      expect(await code(save(tx, owner, set("1,00", "2026-11-26"), at))).toBe("ALREADY_SET");
    }));

  it("correct it with a reason as a new version, keeping the old one readable", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const earlier = new Date("2026-12-07T12:00:00Z");
      const old = await loadOpeningCash(tx, earlier);
      expect(old).not.toBeNull();

      const saved = await save(
        tx,
        owner,
        correct(old, "-250", "2026-12-01", "  Сверка с выпиской банка  "),
        at,
      );
      expect(saved).toEqual({ before: old, after: { cents: -25_000, on: "2026-12-01" } });
      expect(await loadOpeningCash(tx, at)).toEqual({ cents: -25_000, on: "2026-12-01" });
      expect(await loadOpeningCash(tx, earlier)).toEqual(old);

      const entry = (await entries(tx)).at(-1)!;
      expect(entry.action).toBe("update");
      expect(entry.summaryRu).toContain("Начальная касса исправлена:");
      expect(entry.summaryRu).toContain("→ -R$ 250,00 на 01.12.2026. Причина: Сверка с выпиской банка");
      expect(entry.diff).toMatchObject({ before: old, after: { cents: -25_000, on: "2026-12-01" } });
    }));

  it("refuse another role, no confirmation, no reason, a future day, an unchanged value and a correction of nothing", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const other = await personOf(tx, "other");
      const current = (await loadOpeningCash(tx, at))!;
      const amount = String(current.cents / 100);
      const before = (await entries(tx)).length;

      expect(await code(save(tx, other, correct(current, "10", "2026-12-01", "Сверка с банком"), at))).toBe(
        "FORBIDDEN",
      );
      expect(
        await code(save(tx, "not-a-uuid", correct(current, "10", "2026-12-01", "Сверка с банком"), at)),
      ).toBe("FORBIDDEN");
      expect(
        await code(save(tx, owner, correct(current, "10", "2026-12-01", "Сверка с банком", false), at)),
      ).toBe("NOT_CONFIRMED");
      expect(await code(save(tx, owner, correct(current, "10", "2026-12-01", "ок"), at))).toBe("INVALID");
      expect(await code(save(tx, owner, correct(current, "10", "2026-12-09", "Сверка с банком"), at))).toBe(
        "INVALID",
      );
      expect(await code(save(tx, owner, correct(current, "10", "2026-02-30", "Сверка с банком"), at))).toBe(
        "INVALID",
      );
      expect(
        await code(save(tx, owner, correct(current, "10,005", "2026-12-01", "Сверка с банком"), at)),
      ).toBe("INVALID");
      expect(
        await code(save(tx, owner, correct(current, "20000000", "2026-12-01", "Сверка с банком"), at)),
      ).toBe("INVALID");
      expect(await code(save(tx, owner, correct(current, amount, current.on, "Сверка с банком"), at))).toBe(
        "UNCHANGED",
      );

      await tx.delete(schema.settings).where(eq(schema.settings.key, OPENING_CASH_KEY));
      expect(await code(save(tx, owner, correct(current, "10", "2026-12-01", "Сверка с банком"), at))).toBe(
        "NOT_SET",
      );

      expect(
        await tx.select().from(schema.settings).where(eq(schema.settings.key, OPENING_CASH_KEY)),
      ).toHaveLength(0);
      expect(await entries(tx)).toHaveLength(before);
    }));

  it("refuse a correction reviewed against a value that changed meanwhile (another device)", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const shown = (await loadOpeningCash(tx, at))!;
      // The first device saves its correction; the second still shows the old «Было».
      await save(tx, owner, correct(shown, "1.000,00", "2026-12-01", "Сверка с банком"), at);
      const before = (await entries(tx)).length;
      expect(
        await code(save(tx, owner, correct(shown, "2.000,00", "2026-12-01", "Сверка с кассой"), at)),
      ).toBe("STALE");
      expect(await loadOpeningCash(tx, at)).toEqual({ cents: 100_000, on: "2026-12-01" });
      expect(await entries(tx)).toHaveLength(before);
      // Reviewed against the value in force, the same correction goes through.
      const saved = await save(
        tx,
        owner,
        correct({ cents: 100_000, on: "2026-12-01" }, "2.000,00", "2026-12-01", "Сверка с кассой"),
        at,
      );
      expect(saved.before).toEqual({ cents: 100_000, on: "2026-12-01" });
    }));
});
