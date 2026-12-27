import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { metricRegistry } from "@/features/metrics/definitions";
import { rowScopeOf, setRowScope, withRowScope } from "@/server/access/rows";
import { definitionRow, loadMetricDefinitions } from "@/server/metrics/definitions";
import { loadMetricsData } from "@/server/repositories/db/metrics";
import { databaseUrl } from "../db/helpers";
import { asOwner, inWorld } from "../installer/world";

// C-11 on a real PostgreSQL: the registry the migration wrote, and who may read it.

// The rows are read in a scratch database that has only been migrated: another test or the demo seed
// may have written the shared one.
const name = `casaprumo_c11_${randomBytes(4).toString("hex")}`;
const scratchUrl = new URL(databaseUrl());
scratchUrl.pathname = `/${name}`;
const admin = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let migrated: pg.Pool | undefined;
beforeAll(async () => {
  await admin.query(`create database ${name}`);
  migrated = new pg.Pool({ connectionString: scratchUrl.toString(), max: 1 });
  await migrate(drizzle({ client: migrated }), { migrationsFolder: "drizzle" });
}, 60_000);
afterAll(async () => {
  await migrated?.end();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
});

const byKey = <T extends { key: string }>(rows: readonly T[]) =>
  [...rows].sort((a, b) => (a.key < b.key ? -1 : 1));
const keysOf = (rows: readonly { key: string }[]) => rows.map((r) => r.key).sort();

const OWNER_ONLY = metricRegistry.filter((m) => m.ownerOnly).map((m) => m.key as string);
const EVERYONE = metricRegistry.filter((m) => !m.ownerOnly);

describe("metric_definitions (C-11)", () => {
  it("migration 0039 holds exactly the registry of src/features/metrics/definitions.ts", async () => {
    const { rows } = await migrated!.query<{ key: string }>(
      `select key, name_ru as "nameRu", name_pt as "namePt", formula_view as "formulaView", unit,
              good_direction as "goodDirection", aarrr_stage as "aarrrStage", "leading",
              target::float8 as target, min_n as "minN", owner_only as "ownerOnly"
         from metric_definitions`,
    );
    expect(byKey(rows)).toEqual(byKey(metricRegistry.map(definitionRow)));
  });

  it("gives the owner all, a manager all but the margin and profit, anyone else none", () =>
    inWorld(async (tx, w) => {
      const people = await asOwner(tx, async () => {
        const { rows } = await tx.execute<{ role: string; id: string }>(
          sql`select distinct on (role) role::text as role, id from users where status = 'active' order by role, email`,
        );
        return new Map(rows.map((r) => [r.role, r.id]));
      });
      const read = (role: "owner" | "manager" | "installer" | "contractor" | "accountant") =>
        // The scope's person only has to be a user id here: the policy asks for the role.
        withRowScope(tx, rowScopeOf({ role, personId: people.get(role) ?? w.installerA }), (sp) =>
          loadMetricDefinitions(sp),
        );

      expect(byKey(await read("owner"))).toEqual(byKey(metricRegistry));
      const manager = await read("manager");
      expect(byKey(manager)).toEqual(byKey(EVERYONE));
      for (const key of OWNER_ONLY) expect(keysOf(manager)).not.toContain(key);
      for (const role of ["installer", "contractor", "accountant"] as const)
        expect(await read(role), role).toEqual([]);
      // No one named: nothing.
      expect(await loadMetricDefinitions(tx)).toEqual([]);

      // What the Metrics screen gets.
      for (const role of ["owner", "manager"] as const) {
        const data = await withRowScope(
          tx,
          rowScopeOf({ role, personId: people.get(role) ?? w.installerA }),
          (sp) => loadMetricsData(sp, new Date(), { margin: role === "owner" }),
        );
        expect(keysOf(data.definitions), role).toEqual(keysOf(role === "owner" ? metricRegistry : EVERYONE));
      }
    }));

  it("cannot be changed by the app, whoever asks", () =>
    inWorld(async (tx, w) => {
      const scopes = [
        rowScopeOf({ role: "owner", personId: w.installerA }),
        { role: "system", personId: null } as const,
      ];
      for (const scope of scopes)
        for (const change of [
          sql`update metric_definitions set min_n = 1`,
          sql`delete from metric_definitions`,
          sql`insert into metric_definitions (key, name_ru, name_pt, unit, aarrr_stage) values ('x_y', 'x', 'x', 'count', 'revenue')`,
        ]) {
          const refused = tx.transaction(async (sp) => {
            await setRowScope(sp, scope);
            await sp.execute(change);
          });
          await expect(refused).rejects.toMatchObject({ cause: { code: "42501" } });
        }
    }));
});
