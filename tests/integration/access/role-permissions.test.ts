import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { rolePermissionRows } from "@/lib/permissions";
import { allows, loadPermissionMatrix } from "@/server/access/matrix";
import { appDatabaseUrl, databaseUrl, rolledBack } from "../db/helpers";

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
afterAll(() => pool.end());

const sorted = <T extends { role: string; module: string }>(rows: T[]) =>
  [...rows].sort((a, b) => `${a.role}:${a.module}`.localeCompare(`${b.role}:${b.module}`));

describe("role matrix in the database (B-10)", () => {
  it("migration 0011 and the seed hold exactly the default matrix of src/lib/permissions.ts", async () => {
    // Read outside `rolledBack`, which empties the tables: what the migrations (and, in CI, the seed) left.
    const { rows } = await pool.query<{
      role: string;
      module: string;
      canView: boolean;
      canEdit: boolean;
      canExport: boolean;
    }>(
      `select role, module::text, can_view as "canView", can_edit as "canEdit", can_export as "canExport"
         from role_permissions`,
    );
    expect(sorted(rows)).toEqual(sorted(rolePermissionRows()));
  });

  it("the app's own login reads the matrix the server enforces", async () => {
    const app = new pg.Pool({ connectionString: appDatabaseUrl(), max: 1 });
    try {
      const matrix = await loadPermissionMatrix(drizzle({ client: app, schema }));
      expect(allows(matrix, "manager", "orders", "edit")).toBe(true);
      expect(allows(matrix, "manager", "finance", "view")).toBe(false);
      expect(allows(matrix, "accountant", "finance", "export")).toBe(true);
      expect(allows(matrix, "accountant", "finance", "edit")).toBe(false);
      expect(allows(matrix, "installer", "orders", "view")).toBe(false);
    } finally {
      await app.end();
    }
  });

  it("fails closed: a role without rows has no access, a row opens only that cell and never above §4", () =>
    rolledBack(pool, async (client) => {
      const db = drizzle({ client, schema });
      expect(allows(await loadPermissionMatrix(db), "manager", "orders", "view")).toBe(false);
      await client.query(
        "insert into role_permissions (role, module, can_view) values ('manager', 'orders', true), ('manager', 'finance', true)",
      );
      const matrix = await loadPermissionMatrix(db);
      expect(allows(matrix, "manager", "orders", "view")).toBe(true);
      expect(allows(matrix, "manager", "orders", "edit")).toBe(false);
      expect(allows(matrix, "manager", "jobs", "view")).toBe(false);
      // A row widened by hand (B-12c review): §4 gives the manager no Finance, so the gate keeps it shut.
      expect(allows(matrix, "manager", "finance", "view")).toBe(false);
    }));
});
