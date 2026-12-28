import { eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { company } from "@/demo/company";
import type { Role } from "@/demo/types";
import { canAccess } from "@/lib/permissions";
import { rowScopeOf } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit";
import { loadHome } from "@/server/home/load";
import { dbRepositories } from "@/server/repositories/db";
import { databaseUrl } from "../db/helpers";

// H-01 on a real PostgreSQL: Home of the owner and of a manager, each read with
// that person's own row scope. The day is the demo's, the figures the seed's.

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

const homeOf = (tx: DbExecutor, role: Role, personId: string) =>
  loadHome(dbRepositories(tx, rowScopeOf({ role, personId })), (module) => canAccess(role, module), {
    id: personId,
    today: company.today,
    now: company.now,
  });

describe("Home on the database", () => {
  it("gives the owner every block, with the money of Finance and of the unpaid orders", () =>
    seeded(async (tx) => {
      const [owner] = await tx.select().from(schema.users).where(eq(schema.users.role, "owner"));
      const home = await homeOf(tx, "owner", owner.id);
      const repos = dbRepositories(tx, rowScopeOf({ role: "owner", personId: owner.id }));
      const orders = await repos.orders.load();
      const due = Object.values(orders.payments).filter((p) => p.stage === "due");
      const unpaid = home.alerts.find((a) => a.kind === "unpaid");
      expect(unpaid?.count ?? 0).toBe(due.length);
      expect(unpaid?.cents ?? 0).toBe(due.reduce((sum, p) => sum + p.dueCents, 0));
      const finance = await repos.finance.load();
      expect(home.alerts.find((a) => a.kind === "unmatchedPix")?.count ?? 0).toBe(
        finance.unmatchedPix.length,
      );
      expect(home.money).not.toBeNull();
      expect(home.jobs!.today.map((j) => j.time)).toEqual(["09:00", "14:00", "16:30"]);
      expect(home.sales!.quotes).toEqual({ count: 2, cents: 214_000 });
      expect(home.sprint).not.toBeNull();
      expect(home.tasks!.total).toBeGreaterThan(0);
    }));

  it("reads no finance for a manager and shows no sum", () =>
    seeded(async (tx) => {
      const [manager] = await tx
        .insert(schema.users)
        .values({ name: "Gerente", email: "gerente@casaprumo.example", role: "manager" })
        .returning();
      const home = await homeOf(tx, "manager", manager.id);
      expect(home.money).toBeNull();
      expect(home.jobs!.today).toHaveLength(3);
      expect(home.alerts.length).toBeGreaterThan(0);
      expect(home.alerts.every((a) => a.cents === undefined)).toBe(true);
      expect(home.alerts.some((a) => ["unmatchedPix", "payoutsDue", "unaccrued"].includes(a.kind))).toBe(
        false,
      );
      // Somebody else's tasks are not theirs.
      expect(home.tasks).toEqual({ open: [], openCount: 0, total: 0 });
    }));
});
