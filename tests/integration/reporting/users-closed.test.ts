import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Role } from "@/demo/types";
import type { DbExecutor } from "@/server/audit";
import { agentRoleOf } from "@/server/reporting/registry";
import { inWorld } from "../installer/world";

// The `users` table has no row-level security by design (BACKEND B-12a: the sign-in reads it
// before anyone is known). What keeps it from the AI agents is the database's grants: an agent
// runs as casaprumo_agent_<role>, which reads only its reporting views. This test pins that down
// below the app's own check (run_sql_readonly's view list, tests/integration/reporting/views.test.ts),
// for `users` and for the sign-in tables, so a future grant cannot open them unnoticed. Revisit
// before the server goes live (B-47).

const ROLES: readonly Role[] = ["owner", "manager", "installer", "contractor", "accountant"];
const CLOSED = [
  "users",
  "auth_sessions",
  "auth_accounts",
  "auth_verifications",
  "auth_two_factor",
  "auth_backup_codes",
  "auth_devices",
] as const;

/** What the database answers to `query` run as `role` (rolled back to a savepoint either way). */
async function asRole(tx: DbExecutor, role: string, query: ReturnType<typeof sql>): Promise<string> {
  await tx.execute(sql`savepoint closed`);
  try {
    await tx.execute(sql.raw(`set local role ${role}`));
    await tx.execute(query);
    return "read";
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    return cause?.code === "42501" ? "denied" : `error: ${String(error)}`;
  } finally {
    await tx.execute(sql`rollback to savepoint closed`);
  }
}

describe("users and sign-in tables are closed to the AI agents' database roles", () => {
  it("every agent role is refused by the database on users and the auth tables", async () => {
    await inWorld(async (tx) => {
      for (const role of ROLES)
        for (const table of CLOSED)
          expect([
            agentRoleOf(role),
            table,
            await asRole(tx, agentRoleOf(role), sql.raw(`select 1 from public.${table} limit 1`)),
          ]).toEqual([agentRoleOf(role), table, "denied"]);
    });
  });

  it("no reporting view an agent can read shows a person's e-mail, phone or sign-in data", async () => {
    await inWorld(async (tx) => {
      // The catalog, not information_schema: the latter lists only columns the reader may see.
      const { rows: views } = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'reporting' and c.relkind = 'v'`,
      );
      expect(views[0]!.n).toBeGreaterThan(10);
      const { rows } = await tx.execute<{ view: string; column: string }>(
        sql`select c.relname as view, a.attname as column
            from pg_attribute a
            join pg_class c on c.oid = a.attrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'reporting' and c.relkind = 'v' and a.attnum > 0 and not a.attisdropped
              and a.attname ~* '(email|phone|password|secret|token|totp|backup_code)'
            order by 1, 2`,
      );
      expect(rows).toEqual([]);
    });
  });
});
