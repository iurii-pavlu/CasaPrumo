import { and, eq, ne, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { HOLIDAYS_KEY, noHolidayChanges, type HolidayChange } from "@/lib/holidays";
import { DEFAULT_WORKING_HOURS, WORKING_HOURS_KEY, type WorkingHours } from "@/lib/working-time";
import {
  auditContextFromRequest,
  withAudit,
  type AuditContext,
  type AuditRecorder,
  type DbExecutor,
} from "@/server/audit";
import { systemScope } from "@/server/access/rows";
import { loadWorkCalendar, WorkCalendarError } from "@/server/calendar";
import { dbRepositories } from "@/server/repositories/db";
import { CompanySettingsError } from "@/server/settings";
import { changeHolidays, HolidayChangeRefused, saveWorkingHours } from "@/server/settings/work-calendar";
import { databaseUrl } from "../db/helpers";

// C-02 on a real PostgreSQL: Settings → Компания → «Рабочие часы» and «Праздники». Each change of
// the owner's adds the next version of its setting, in force from that moment, and is journalled;
// the calendar the follow-ups and the cases read follows it, per city.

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

/** The active owner, or (for "manager") any active person who is not the owner. */
async function personOf(tx: DbExecutor, role: "owner" | "manager") {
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

const as = <T>(
  tx: DbExecutor,
  actorId: string,
  role: "owner" | "manager",
  work: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
) => {
  const context: AuditContext = auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
    actorType: "user",
    actorId,
    actorRole: role,
  });
  return withAudit(tx, context, work);
};

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof CompanySettingsError) return error.code;
    if (error instanceof HolidayChangeRefused) return error.reason;
    if (error instanceof WorkCalendarError) return error.key;
    throw error;
  }
}

const versions = async (tx: DbExecutor, key: string) =>
  (
    await tx
      .select({ version: schema.settings.version })
      .from(schema.settings)
      .where(eq(schema.settings.key, key))
      .orderBy(schema.settings.version)
  ).map((r) => r.version);

const summaries = async (tx: DbExecutor, key: string) =>
  (
    await tx
      .select({ summary: schema.auditEvents.summaryRu })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.entityId, key))
      .orderBy(schema.auditEvents.seq)
  ).map((r) => r.summary);

const before = new Date("2027-01-04T12:00:00Z");
const at = new Date("2027-01-05T12:00:00Z");
const later = new Date("2027-01-06T12:00:00Z");
const newWeek: WorkingHours = { ...DEFAULT_WORKING_HOURS, sat: null, fri: { from: "08:00", to: "17:00" } };

describe("work calendar (C-02)", () => {
  it("working hours: the default until the owner saves, then the version in force, journalled", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      expect((await loadWorkCalendar(tx, "blumenau", at)).hours).toEqual(DEFAULT_WORKING_HOURS);
      const changes = await as(tx, owner, "owner", (inner, audit) =>
        saveWorkingHours(inner, audit, owner, newWeek, at),
      );
      expect(changes.map((c) => c.day)).toEqual(["fri", "sat"]);
      expect((await loadWorkCalendar(tx, "blumenau", at)).hours).toEqual(newWeek);
      expect((await loadWorkCalendar(tx, "blumenau", before)).hours).toEqual(DEFAULT_WORKING_HOURS);
      expect(await versions(tx, WORKING_HOURS_KEY)).toEqual([1]);
      expect(await summaries(tx, WORKING_HOURS_KEY)).toEqual([
        "Рабочие часы изменены: пятница: 08:00–18:00 → 08:00–17:00; суббота: 08:00–12:00 → выходной",
      ]);
      expect(
        await codeOf(
          as(tx, owner, "owner", (inner, audit) => saveWorkingHours(inner, audit, owner, newWeek, later)),
        ),
      ).toBe("UNCHANGED");
      const closed = Object.fromEntries(
        Object.keys(newWeek).map((d) => [d, null]),
      ) as unknown as WorkingHours;
      expect(
        await codeOf(
          as(tx, owner, "owner", (inner, audit) => saveWorkingHours(inner, audit, owner, closed, later)),
        ),
      ).toBe("INVALID");
      expect(await versions(tx, WORKING_HOURS_KEY)).toEqual([1]);
    }));

  it("holidays: work on an official day, add and remove an own day, per city and journalled", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const change = (next: HolidayChange, when = at) =>
        as(tx, owner, "owner", (inner, audit) => changeHolidays(inner, audit, owner, next, when));
      const closed = async (city: string, date: string, when = at) =>
        (await loadWorkCalendar(tx, city, when)).closed.has(date);

      expect(await closed("blumenau", "2027-09-02")).toBe(true);
      expect(await closed("balneario-camboriu", "2027-09-02")).toBe(false);

      await change({ type: "work", id: "2027-09-02:blumenau", working: true });
      expect(await closed("blumenau", "2027-09-02")).toBe(false);
      expect(await closed("blumenau", "2027-09-02", before)).toBe(true);

      await change({ type: "add", date: "2027-02-08", scope: "blumenau", name: "Férias" }, later);
      expect(await closed("blumenau", "2027-02-08", later)).toBe(true);
      expect(await closed("balneario-camboriu", "2027-02-08", later)).toBe(false);
      expect(
        await codeOf(change({ type: "add", date: "2027-02-08", scope: "blumenau", name: "De novo" }, later)),
      ).toBe("exists");

      await change({ type: "remove", id: "2027-02-08:blumenau" }, new Date("2027-01-07T12:00:00Z"));
      expect(await versions(tx, HOLIDAYS_KEY)).toEqual([1, 2, 3]);
      expect(await summaries(tx, HOLIDAYS_KEY)).toEqual([
        "Праздник 02/09/2027 «День города» (Блуменау): работаем в этот день",
        "Добавлен выходной 08/02/2027 «Férias» (Блуменау)",
        "Убран выходной 08/02/2027 «Férias» (Блуменау)",
      ]);
    }));

  it("refuses anyone but the active owner; nothing is written", () =>
    seeded(async (tx) => {
      const manager = await personOf(tx, "manager");
      expect(
        await codeOf(
          as(tx, manager, "manager", (inner, audit) => saveWorkingHours(inner, audit, manager, newWeek, at)),
        ),
      ).toBe("FORBIDDEN");
      expect(
        await codeOf(
          as(tx, manager, "manager", (inner, audit) =>
            changeHolidays(inner, audit, manager, { type: "work", id: "2027-09-07:BR", working: true }, at),
          ),
        ),
      ).toBe("FORBIDDEN");
      expect([...(await versions(tx, HOLIDAYS_KEY)), ...(await versions(tx, WORKING_HOURS_KEY))]).toEqual([]);
    }));

  it("a row that does not parse stops the readers, shows the defaults and is replaced by a save", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      // In force also for the screen, which reads the calendar of today.
      const longAgo = new Date("2026-12-01T12:00:00Z");
      await tx.insert(schema.settings).values([
        { key: WORKING_HOURS_KEY, value: { mon: "08" }, version: 1, effectiveFrom: longAgo },
        { key: HOLIDAYS_KEY, value: { working: "all" }, version: 1, effectiveFrom: longAgo },
      ]);
      expect(await codeOf(loadWorkCalendar(tx, "blumenau", at))).toBe(WORKING_HOURS_KEY);
      expect(await dbRepositories(tx, systemScope).settings.workCalendar()).toMatchObject({
        hours: DEFAULT_WORKING_HOURS,
        holidays: noHolidayChanges,
      });
      // The defaults themselves can be saved over it.
      await as(tx, owner, "owner", (inner, audit) =>
        saveWorkingHours(inner, audit, owner, DEFAULT_WORKING_HOURS, at),
      );
      expect(await codeOf(loadWorkCalendar(tx, "blumenau", at))).toBe(HOLIDAYS_KEY);
      await as(tx, owner, "owner", (inner, audit) =>
        changeHolidays(inner, audit, owner, { type: "work", id: "2027-09-07:BR", working: true }, at),
      );
      expect(await codeOf(loadWorkCalendar(tx, "blumenau", at))).toBeNull();
    }));
});
