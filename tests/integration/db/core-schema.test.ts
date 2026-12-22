import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { rolePermissionRows } from "@/lib/permissions";
import { databaseUrl, errorCodeOf, rolledBack } from "./helpers";

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
afterAll(() => pool.end());

const tables = [
  "audit_events",
  "backup_runs",
  "cities",
  "files",
  "job_runs",
  "role_permissions",
  "settings",
  "stage_cities",
  "stages",
  "users",
];

describe("migrations (B-02)", () => {
  it("applied every migration in drizzle/", async () => {
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: unknown[] };
    const { rows } = await pool.query("select count(*)::int as n from drizzle.__drizzle_migrations");
    expect(rows[0].n).toBe(journal.entries.length);
  });

  it("created the core tables of part 1", async () => {
    const { rows } = await pool.query(
      "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
    );
    expect(rows.map((row) => row.table_name)).toEqual(expect.arrayContaining(tables));
  });
});

describe("uuid_generate_v7()", () => {
  it("makes version 7 ids that sort by time", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { rows } = await pool.query("select uuid_generate_v7()::text as id");
      ids.push(rows[0].id);
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect([...ids].sort()).toEqual(ids);
    const ms = parseInt(ids[0].slice(0, 8) + ids[0].slice(9, 13), 16);
    expect(Math.abs(ms - Date.now())).toBeLessThan(60_000);
  });
});

describe("users and role_permissions", () => {
  it("stores a user with a v7 id and defaults", () =>
    rolledBack(pool, async (client) => {
      const db = drizzle({ client, schema });
      const [user] = await db
        .insert(schema.users)
        .values({
          name: "Ana Teste",
          email: "Ana@Example.test",
          role: "manager",
          phoneE164: "+5547999990000",
        })
        .returning();
      expect(user.id).toMatch(/^[0-9a-f-]{14}7/);
      expect(user).toMatchObject({ status: "invited", locale: "ru", totpEnabled: false });
    }));

  it("refuses a second account with the same e-mail in another letter case", () =>
    rolledBack(pool, async (client) => {
      await client.query("insert into users (name, email, role) values ('A', 'ana@example.test', 'owner')");
      expect(
        await errorCodeOf(
          client,
          "insert into users (name, email, role) values ('B', 'ANA@example.test', 'manager')",
        ),
      ).toBe("23505");
    }));

  it("refuses a phone that is not E.164", () =>
    rolledBack(pool, async (client) => {
      expect(
        await errorCodeOf(
          client,
          "insert into users (name, email, role, phone_e164) values ('A', 'a@x.test', 'owner', '47 99999-0000')",
        ),
      ).toBe("23514");
    }));

  it("takes the whole role matrix of the app", () =>
    rolledBack(pool, async (client) => {
      const db = drizzle({ client, schema });
      const rows = rolePermissionRows();
      await db.insert(schema.rolePermissions).values(rows);
      const owner = await db
        .select()
        .from(schema.rolePermissions)
        .where(eq(schema.rolePermissions.role, "owner"));
      expect(owner).toHaveLength(rows.filter((row) => row.role === "owner").length);
      expect(owner.every((row) => row.canView)).toBe(true);
    }));

  it("refuses edit or export without view", () =>
    rolledBack(pool, async (client) => {
      expect(
        await errorCodeOf(
          client,
          "insert into role_permissions (role, module, can_view, can_edit) values ('installer', 'finance', false, true)",
        ),
      ).toBe("23514");
    }));
});

describe("cities and stages", () => {
  it("links a stage to its cities and keeps a city that a stage uses", () =>
    rolledBack(pool, async (client) => {
      const db = drizzle({ client, schema });
      const [blu] = await db
        .insert(schema.cities)
        .values({ code: "BLU", slug: "blumenau", name: "Blumenau", launched: true, launchedAt: new Date() })
        .returning();
      const [stage] = await db.insert(schema.stages).values({ name: "Этап 1" }).returning();
      await db.insert(schema.stageCities).values({ stageId: stage.id, cityId: blu.id });
      expect(stage.launchRule).toEqual({});
      expect(await errorCodeOf(client, "delete from cities where id = $1", [blu.id])).toBe("23503");
    }));

  it("refuses a launch date for a city that is not launched", () =>
    rolledBack(pool, async (client) => {
      expect(
        await errorCodeOf(
          client,
          "insert into cities (code, slug, name, launched, launched_at) values ('ITJ', 'itajai', 'Itajaí', false, now())",
        ),
      ).toBe("23514");
    }));
});

describe("settings, files, job_runs, backup_runs", () => {
  it("keeps every version of a setting once", () =>
    rolledBack(pool, async (client) => {
      await client.query(`insert into settings (key, value) values ('quote.validity_days', '7')`);
      await client.query(
        `insert into settings (key, value, version) values ('quote.validity_days', '10', 2)`,
      );
      expect(
        await errorCodeOf(
          client,
          `insert into settings (key, value, version) values ('quote.validity_days', '14', 2)`,
        ),
      ).toBe("23505");
    }));

  it("keeps one row per stored file", () =>
    rolledBack(pool, async (client) => {
      const sql =
        "insert into files (s3_key, mime, size_bytes) values ('jobs/a/before-1.webp', 'image/webp', 120000)";
      await client.query(sql);
      expect(await errorCodeOf(client, sql)).toBe("23505");
    }));

  it("needs a finish time exactly when a run is over", () =>
    rolledBack(pool, async (client) => {
      await client.query("insert into job_runs (job) values ('followup_dispatch')");
      expect(
        await errorCodeOf(client, "insert into job_runs (job, status) values ('followup_dispatch', 'ok')"),
      ).toBe("23514");
      await client.query(
        "insert into backup_runs (kind, status, finished_at, size_bytes) values ('full', 'ok', now(), 1024)",
      );
      expect(
        await errorCodeOf(client, "insert into backup_runs (kind, finished_at) values ('wal', now())"),
      ).toBe("23514");
    }));
});

describe("app role casaprumo_app", () => {
  it("reads and writes the business tables", () =>
    rolledBack(pool, async (client) => {
      await client.query("set local role casaprumo_app");
      // People are written only in a marked transaction (S5b, migration 0033): here the server's.
      await client.query("select set_config('casaprumo.scope_role', 'system', true)");
      await client.query("insert into users (name, email, role) values ('App', 'app@x.test', 'manager')");
      const { rowCount } = await client.query(
        "update users set position = 'Менеджер' where email = 'app@x.test'",
      );
      expect(rowCount).toBe(1);
      await client.query("insert into job_runs (job) values ('metrics_refresh')");
    }));

  it("cannot change the schema", () =>
    rolledBack(pool, async (client) => {
      await client.query("set local role casaprumo_app");
      expect(await errorCodeOf(client, "alter table users add column x int")).toBe("42501");
      expect(await errorCodeOf(client, "drop table settings")).toBe("42501");
    }));
});
