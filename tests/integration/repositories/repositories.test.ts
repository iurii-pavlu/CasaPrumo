import { eq, inArray, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { ledgerEntries as demoLedger, payouts as demoPayouts } from "@/demo/finance";
import { scheduledJobs } from "@/demo/jobs";
import { orders as demoOrders } from "@/demo/orders";
import { auditContextFromRequest, auditedExport, type DbExecutor } from "@/server/audit";
import { clientDataFile } from "@/server/exports/client-data";
import { ledgerFile, packageFile } from "@/server/exports/finance";
import { sumCents } from "@/lib/money";
import { dbRepositories } from "@/server/repositories/db";
import { databaseUrl } from "../db/helpers";

// B-06a on a real PostgreSQL: the database repositories read the demo seed
// back in the shapes the Phase A screens use, and an export writes its
// journal line. Each test empties the tables, seeds the demo set and rolls back.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

/** Runs `fn` on a freshly seeded database inside a transaction that is always rolled back. */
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

describe("database repositories", () => {
  it("read Orders and Clients as the board shows them", () =>
    seeded(async (tx) => {
      const data = await dbRepositories(tx).orders.load();
      const fernanda = data.clients.find((c) => c.firstName === "Fernanda");
      expect(fernanda).toBeDefined();
      expect(fernanda!.phoneMasked).toMatch(/^\+55 \d{2} 9····-\d{4}$/);

      // Every demo board order is there, in the same column.
      for (const demo of demoOrders) {
        const row = data.orders.find((o) => o.number === demo.number);
        expect(row, demo.number).toBeDefined();
        expect(row!.status, demo.number).toBe(demo.status);
      }
      expect(data.defaultOrderNumber).not.toBeNull();
      expect(data.people.some((p) => p.role === "installer")).toBe(true);
      expect(Object.keys(data.clientProfiles)).toContain(fernanda!.id);
    }));

  it("read the week's jobs with their installers", () =>
    seeded(async (tx) => {
      const data = await dbRepositories(tx).jobs.load();
      expect(data.jobs).toHaveLength(scheduledJobs.length);
      const installers = new Set(data.people.filter((p) => p.role === "installer").map((p) => p.id));
      for (const job of data.jobs) expect(installers.has(job.installerId), job.orderNumber).toBe(true);
      expect(new Set(data.jobs.map((j) => j.orderNumber))).toEqual(
        new Set(scheduledJobs.map((j) => j.orderNumber)),
      );
    }));

  it("open a quote with its saved draft, and none for an unknown order", () =>
    seeded(async (tx) => {
      const quotes = dbRepositories(tx).quotes;
      expect(await quotes.ids()).toContain("0151");
      const source = await quotes.load("0151");
      expect(source?.client.firstName).toBe("Patrícia");
      expect(source?.saved?.items).toHaveLength(2);
      expect(await quotes.load("9999")).toBeNull();
      expect(await quotes.load("drop table")).toBeNull();
    }));

  it("journal a client data export in the same transaction as the file", () =>
    seeded(async (tx) => {
      const repositories = dbRepositories(tx);
      const { clients } = await repositories.orders.load();
      const fernanda = clients.find((c) => c.firstName === "Fernanda")!;
      const fileName = `casa-prumo-client-${fernanda.id}-2026-12-07.json`;
      const context = auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
        actorType: "user",
        actorId: null,
        actorRole: null,
      });
      const file = await auditedExport(
        tx,
        context,
        { section: "orders", entityType: "client_data", fileName, format: "json" },
        async (inner) =>
          clientDataFile(await dbRepositories(inner).orders.load(), fernanda.id, "2026-12-07", "db")!,
      );
      expect(JSON.parse(file.content)).toMatchObject({
        client: { name: "Fernanda" },
        note: "Casa Prumo · LGPD art. 18",
      });

      const [entry] = await tx
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.entityId, fileName));
      expect(entry).toMatchObject({ action: "export", section: "orders", entityType: "client_data" });
      expect(entry.summaryRu).toContain(fileName);
    }));

  it("read Finance: the ledger with its order links, payouts and package months", () =>
    seeded(async (tx) => {
      const data = await dbRepositories(tx).finance.load();
      expect(data.ledger).toHaveLength(demoLedger.length);
      // Same money per type and per order as the demo set.
      for (const type of ["income", "expense", "investment"] as const) {
        const cents = (list: readonly { type: string; amountCents: number }[]) =>
          sumCents(list.filter((e) => e.type === type).map((e) => e.amountCents));
        expect(cents(data.ledger), type).toBe(cents(demoLedger));
      }
      const byOrder = (list: readonly { orderNumber?: string }[]) =>
        list.map((e) => e.orderNumber ?? "").sort();
      expect(byOrder(data.ledger)).toEqual(byOrder(demoLedger));
      const people = new Set(data.people.map((p) => p.id));
      for (const e of data.ledger) if (e.personId) expect(people.has(e.personId)).toBe(true);

      expect(data.payouts).toHaveLength(demoPayouts.length);
      expect(data.payouts[0]).toMatchObject({
        accruedCents: demoPayouts[0].accruedCents,
        dueDate: demoPayouts[0].dueDate,
        status: "due",
      });
      expect(data.payModels.map((m) => m.type)).toEqual(["pct_of_job"]);
      expect(data.unmatchedPix).toEqual([]);
      expect(data.accountantPackages.map((p) => p.month)).toEqual(["2026-11", "2026-12"]);
      expect(data.orders.length).toBeGreaterThan(0);
    }));

  it("journal the ledger and accountant package exports", () =>
    seeded(async (tx) => {
      const context = auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
        actorType: "user",
        actorId: null,
        actorRole: null,
      });
      const ledger = await auditedExport(
        tx,
        context,
        { section: "finance", entityType: "ledger", fileName: "casa-prumo-ledger-test.csv", format: "csv" },
        async (inner) =>
          ledgerFile(
            await dbRepositories(inner).finance.load(),
            { city: "all", type: "expense", onlyMissing: false },
            "pt-BR",
          ),
      );
      expect(ledger.rowCount).toBe(demoLedger.filter((e) => e.type === "expense").length);
      const pkg = await auditedExport(
        tx,
        context,
        {
          section: "finance",
          entityType: "accountant_package",
          fileName: "casa-prumo-contador-test.csv",
          format: "csv",
        },
        async (inner) => packageFile(await dbRepositories(inner).finance.load(), "2026-11", "2026-12-07")!,
      );
      expect(pkg.content).toContain("Receita;");

      const entries = await tx
        .select()
        .from(schema.auditEvents)
        .where(
          inArray(schema.auditEvents.entityId, [
            "casa-prumo-ledger-test.csv",
            "casa-prumo-contador-test.csv",
          ]),
        );
      expect(entries.map((e) => e.entityType).sort()).toEqual(["accountant_package", "ledger"]);
      expect(entries.every((e) => e.action === "export" && e.section === "finance")).toBe(true);
    }));
});
