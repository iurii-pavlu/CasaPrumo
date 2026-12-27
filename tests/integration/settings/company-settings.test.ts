import { and, eq, inArray, ne, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { defaultCompanySettings, type CompanySettings } from "@/features/settings/company-logic";
import { auditContextFromRequest, withAudit, type DbExecutor } from "@/server/audit";
import { CASE_RULES_KEY } from "@/features/orders/case-form";
import { loadCaseRules } from "@/server/cases/service";
import { JOB_RULES_KEY, loadJobRules } from "@/server/installer/rules";
import {
  loadQuoteSettings,
  loadTravelFeeCents,
  QUOTE_RULES_KEY,
  TRAVEL_KEY,
  WASHING_KEY,
} from "@/server/quotes/rules";
import { CompanySettingsError, loadCompanySettings, saveCompanySettings } from "@/server/settings";
import { systemScope } from "@/server/access/rows";
import { dbRepositories } from "@/server/repositories/db";
import { databaseUrl } from "../db/helpers";

// B-06c on a real PostgreSQL: Settings → Компания reads the `settings` rows the
// quote engine prices with, and an owner's save adds the next version of each
// changed key, in force from that moment, with one journal entry.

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

/** An active person of the role, or (for "manager") any active person who is not the owner. */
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

const context = (actorId: string, role: "owner" | "manager") =>
  auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
    actorType: "user",
    actorId,
    actorRole: role,
  });

const save = (tx: DbExecutor, actorId: string, role: "owner" | "manager", next: CompanySettings, at: Date) =>
  withAudit(tx, context(actorId, role), (inner, audit) =>
    saveCompanySettings(inner, audit, actorId, next, at),
  );

describe("company settings", () => {
  it("read the seeded quote settings in the screen's shape", () =>
    seeded(async (tx) => {
      const company = await dbRepositories(tx, systemScope).settings.company();
      expect(company).toEqual(defaultCompanySettings);
    }));

  it("save the owner's change as a new version from now, journalled", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const before = new Date("2026-12-07T12:00:00Z");
      const at = new Date("2026-12-08T12:00:00Z");
      const next: CompanySettings = {
        ...defaultCompanySettings,
        targetTicketCents: 80_000,
        urgentBp: 3_000,
        travel: { ...defaultCompanySettings.travel, blumenau: { feeCents: 1_500, costCents: 2_000 } },
      };
      const saved = await save(tx, owner, "owner", next, at);
      expect(saved.settings).toEqual(next);
      expect(saved.changes.map((c) => c.field)).toEqual(["target", "urgent", "travelFee"]);

      // The quote engine prices with the new values from that moment on, and with the old ones before it.
      expect((await loadQuoteSettings(tx, at)).targetTicketCents).toBe(80_000);
      expect((await loadQuoteSettings(tx, before)).targetTicketCents).toBe(75_000);
      expect(await loadTravelFeeCents(tx, "blumenau", at)).toBe(1_500);
      expect(await loadTravelFeeCents(tx, "blumenau", before)).toBe(0);

      const rows = await tx
        .select({ key: schema.settings.key, version: schema.settings.version, by: schema.settings.createdBy })
        .from(schema.settings)
        .where(eq(schema.settings.effectiveFrom, at));
      expect(rows.sort((a, b) => a.key.localeCompare(b.key))).toEqual([
        { key: QUOTE_RULES_KEY, version: 2, by: owner },
        { key: TRAVEL_KEY, version: 2, by: owner },
      ]);
      const [entry] = await tx
        .select()
        .from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.section, "settings"), eq(schema.auditEvents.actorId, owner)));
      expect(entry.action).toBe("update");
      expect(entry.summaryRu).toContain("цель среднего чека: R$ 750,00 → R$ 800,00");
    }));

  it("keep a city's travel when only the rules change, and add no travel row", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const at = new Date("2026-12-08T12:00:00Z");
      await save(tx, owner, "owner", { ...defaultCompanySettings, validityDays: 10 }, at);
      const travelRows = await tx.select().from(schema.settings).where(eq(schema.settings.key, TRAVEL_KEY));
      expect(travelRows).toHaveLength(1);
      expect((await loadCompanySettings(tx, at)).validityDays).toBe(10);
    }));

  it("save the minimum order with washing under its own key, leaving quote.rules as it was (B-50)", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      // As the web app writes it: an unmarked settings write from this role is refused (migration 0035).
      await tx.execute(sql`set local role casaprumo_app`);
      const before = new Date("2026-12-07T12:00:00Z");
      const at = new Date("2026-12-08T12:00:00Z");
      const saved = await save(
        tx,
        owner,
        "owner",
        { ...defaultCompanySettings, washingMinimumCents: 30_000 },
        at,
      );
      expect(saved.changes).toEqual([{ field: "washingMinimum", kind: "money", from: 25_000, to: 30_000 }]);
      // From that moment on; a quote priced before keeps the R$ 250 of its own moment.
      expect((await loadQuoteSettings(tx, at)).washingMinimumCents).toBe(30_000);
      expect((await loadQuoteSettings(tx, before)).washingMinimumCents).toBe(25_000);
      const rows = await tx
        .select({ key: schema.settings.key, value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.effectiveFrom, at));
      expect(rows).toEqual([{ key: WASHING_KEY, value: { minimumCents: 30_000 } }]);
      const [entry] = await tx
        .select()
        .from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.section, "settings"), eq(schema.auditEvents.actorId, owner)));
      expect(entry.summaryRu).toContain("минимальный заказ с мойкой: R$ 250,00 → R$ 300,00");
    }));

  it("save the minimum after-photos as a new jobs.rules version, and nothing for the quote", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const before = new Date("2026-12-07T12:00:00Z");
      const at = new Date("2026-12-08T12:00:00Z");
      const saved = await save(tx, owner, "owner", { ...defaultCompanySettings, minPhotosAfter: 3 }, at);
      expect(saved.changes).toEqual([{ field: "minPhotosAfter", kind: "count", from: 2, to: 3 }]);
      // The installer's Finish reads the same row (B-21a), from that moment on.
      expect((await loadJobRules(tx, at)).minPhotosAfter).toBe(3);
      expect((await loadJobRules(tx, before)).minPhotosAfter).toBe(2);
      const rows = await tx
        .select({ key: schema.settings.key, value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.effectiveFrom, at));
      expect(rows).toEqual([{ key: JOB_RULES_KEY, value: { minPhotosAfter: 3 } }]);
      const [entry] = await tx
        .select()
        .from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.section, "settings"), eq(schema.auditEvents.actorId, owner)));
      expect(entry.summaryRu).toContain("мин. фото после работы: 2 → 3");
      expect(
        await withAudit(tx, context(owner, "owner"), (inner, audit) =>
          saveCompanySettings(inner, audit, owner, { ...defaultCompanySettings, minPhotosAfter: 21 }, at),
        ).catch((error: unknown) => (error instanceof CompanySettingsError ? error.code : error)),
      ).toBe("INVALID");
    }));

  it("save the case answer times as a new cases.rules version, journalled, from that moment on", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const before = new Date("2026-12-07T12:00:00Z");
      const at = new Date("2026-12-08T12:00:00Z");
      const saved = await save(
        tx,
        owner,
        "owner",
        { ...defaultCompanySettings, complaintHours: 12, warrantyHours: 96 },
        at,
      );
      expect(saved.changes).toEqual([
        { field: "complaintHours", kind: "hours", from: 24, to: 12 },
        { field: "warrantyHours", kind: "hours", from: 72, to: 96 },
      ]);
      // A case opened from that moment takes the new hours; one opened before keeps its own (B-20).
      expect(await loadCaseRules(tx, at)).toEqual({ complaintHours: 12, warrantyHours: 96 });
      expect(await loadCaseRules(tx, before)).toEqual({ complaintHours: 24, warrantyHours: 72 });
      const rows = await tx
        .select({ key: schema.settings.key, value: schema.settings.value, by: schema.settings.createdBy })
        .from(schema.settings)
        .where(eq(schema.settings.effectiveFrom, at));
      expect(rows).toEqual([
        { key: CASE_RULES_KEY, value: { complaintHours: 12, warrantyHours: 96 }, by: owner },
      ]);
      const [entry] = await tx
        .select()
        .from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.section, "settings"), eq(schema.auditEvents.actorId, owner)));
      expect(entry.summaryRu).toContain(
        "срок ответа на жалобу: 24 ч → 12 ч; срок ответа по гарантии: 72 ч → 96 ч",
      );
      expect((await loadCompanySettings(tx, at)).complaintHours).toBe(12);

      const manager = await personOf(tx, "manager");
      const code = (p: Promise<unknown>) =>
        p.then(
          () => "saved",
          (error: unknown) => (error instanceof CompanySettingsError ? error.code : String(error)),
        );
      for (const bad of [0, 721, 1.5])
        expect(
          await code(save(tx, owner, "owner", { ...defaultCompanySettings, complaintHours: bad }, at)),
        ).toBe("INVALID");
      expect(
        await code(save(tx, manager, "manager", { ...defaultCompanySettings, warrantyHours: 48 }, at)),
      ).toBe("FORBIDDEN");
      const cases = await tx.select().from(schema.settings).where(eq(schema.settings.key, CASE_RULES_KEY));
      expect(cases).toHaveLength(1);
    }));

  it("refuse a manager, an unchanged save and a value outside the limits, saving nothing", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const at = new Date("2026-12-08T12:00:00Z");
      const code = async (p: Promise<unknown>) => {
        try {
          await p;
          return "saved";
        } catch (error) {
          return error instanceof CompanySettingsError ? error.code : String(error);
        }
      };
      expect(await code(save(tx, manager, "manager", { ...defaultCompanySettings, urgentBp: 1 }, at))).toBe(
        "FORBIDDEN",
      );
      expect(await code(save(tx, owner, "owner", defaultCompanySettings, at))).toBe("UNCHANGED");
      expect(
        await code(save(tx, owner, "owner", { ...defaultCompanySettings, highCeilingBp: 10_001 }, at)),
      ).toBe("INVALID");
      expect(
        await code(save(tx, "not-a-uuid", "owner", { ...defaultCompanySettings, urgentBp: 1 }, at)),
      ).toBe("FORBIDDEN");
      expect(
        await tx
          .select()
          .from(schema.settings)
          .where(inArray(schema.settings.key, [QUOTE_RULES_KEY, TRAVEL_KEY])),
      ).toHaveLength(2);
      expect(
        await tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.section, "settings")),
      ).toHaveLength(0);
    }));
});
