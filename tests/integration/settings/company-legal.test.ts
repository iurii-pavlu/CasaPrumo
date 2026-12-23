import { and, eq, ne, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { COMPANY_LEGAL_KEY, type CompanyLegal } from "@/features/settings/legal-logic";
import { auditContextFromRequest, withAudit, type DbExecutor } from "@/server/audit";
import { systemScope } from "@/server/access/rows";
import { loadQuotePdfSource } from "@/server/quotes/pdf/data";
import { dbRepositories } from "@/server/repositories/db";
import { CompanySettingsError, loadCompanyLegal, saveCompanyLegal } from "@/server/settings";
import { databaseUrl } from "../db/helpers";

// B-48a on a real PostgreSQL: Settings → Компания → «Реквизиты». The owner's save adds the next
// version of `company.legal`, in force from that moment, journalled «было → стало»; the quote PDF
// reads the version in force at its own moment, and an empty CNPJ is simply left out.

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

const save = (tx: DbExecutor, actorId: string, role: "owner" | "manager", next: CompanyLegal, at: Date) =>
  withAudit(
    tx,
    auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
      actorType: "user",
      actorId,
      actorRole: role,
    }),
    (inner, audit) => saveCompanyLegal(inner, audit, actorId, next, at),
  );

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof CompanySettingsError) return error.code;
    throw error;
  }
}

const withCnpj: CompanyLegal = {
  tradeName: "Casa Prumo",
  legalName: "Casa Prumo Instalações Ltda",
  cnpj: "11222333000181",
  city: "Blumenau, SC",
};

describe("company legal data", () => {
  it("reads the defaults until the owner saves, and the version in force afterwards", () =>
    seeded(async (tx) => {
      expect(await dbRepositories(tx, systemScope).settings.legal()).toEqual({
        tradeName: "Casa Prumo",
        city: "Blumenau, SC",
      });
      const owner = await personOf(tx, "owner");
      const before = new Date("2026-12-07T12:00:00Z");
      const at = new Date("2026-12-08T12:00:00Z");
      const saved = await save(tx, owner, "owner", withCnpj, at);
      expect(saved.changes).toEqual([
        { field: "legalName", from: null, to: "Casa Prumo Instalações Ltda" },
        { field: "cnpj", from: null, to: "11.222.333/0001-81" },
      ]);
      expect(await loadCompanyLegal(tx, at)).toEqual(withCnpj);
      expect(await loadCompanyLegal(tx, before)).toEqual({ tradeName: "Casa Prumo", city: "Blumenau, SC" });

      const rows = await tx.select().from(schema.settings).where(eq(schema.settings.key, COMPANY_LEGAL_KEY));
      expect(rows.map((r) => [r.version, r.createdBy, r.effectiveFrom.toISOString()])).toEqual([
        [1, owner, at.toISOString()],
      ]);
      const [entry] = await tx
        .select()
        .from(schema.auditEvents)
        .where(
          and(eq(schema.auditEvents.entityId, COMPANY_LEGAL_KEY), eq(schema.auditEvents.actorId, owner)),
        );
      expect(entry).toMatchObject({ section: "settings", action: "update" });
      expect(entry.summaryRu).toContain("юридическое название: — → Casa Prumo Instalações Ltda");
      expect(entry.summaryRu).toContain("CNPJ: — → ");

      // Emptied again: the next version has no CNPJ, so the PDF prints none.
      const later = new Date("2026-12-09T12:00:00Z");
      const cleared = await save(tx, owner, "owner", { ...withCnpj, cnpj: undefined }, later);
      expect(cleared.changes).toEqual([{ field: "cnpj", from: "11.222.333/0001-81", to: null }]);
      expect((await loadCompanyLegal(tx, later)).cnpj).toBeUndefined();
      expect(
        (await tx.select().from(schema.settings).where(eq(schema.settings.key, COMPANY_LEGAL_KEY))).length,
      ).toBe(2);
    }));

  it("is what the quote PDF prints, at the moment of the PDF", () =>
    seeded(async (tx) => {
      const [order] = await tx
        .select({ number: schema.orders.number })
        .from(schema.orders)
        .innerJoin(schema.quotes, eq(schema.quotes.orderId, schema.orders.id))
        .limit(1);
      const owner = await personOf(tx, "owner");
      const at = new Date("2026-12-08T12:00:00Z");
      await save(tx, owner, "owner", withCnpj, at);
      expect((await loadQuotePdfSource(tx, order.number, at))?.company).toEqual(withCnpj);
      expect((await loadQuotePdfSource(tx, order.number, new Date("2026-12-07T12:00:00Z")))?.company).toEqual(
        {
          tradeName: "Casa Prumo",
          city: "Blumenau, SC",
        },
      );
    }));

  it("refuses a manager, a CNPJ with wrong check digits and a save that changes nothing", () =>
    seeded(async (tx) => {
      const at = new Date("2026-12-08T12:00:00Z");
      const manager = await personOf(tx, "manager");
      expect(await codeOf(save(tx, manager, "manager", withCnpj, at))).toBe("FORBIDDEN");
      const owner = await personOf(tx, "owner");
      expect(await codeOf(save(tx, owner, "owner", { ...withCnpj, cnpj: "11222333000182" }, at))).toBe(
        "INVALID",
      );
      expect(
        await codeOf(save(tx, owner, "owner", { tradeName: "Casa Prumo", city: "Blumenau, SC" }, at)),
      ).toBe("UNCHANGED");
      expect(
        await tx.select().from(schema.settings).where(eq(schema.settings.key, COMPANY_LEGAL_KEY)),
      ).toEqual([]);
      expect(
        await tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.entityId, COMPANY_LEGAL_KEY)),
      ).toEqual([]);
    }));
});
