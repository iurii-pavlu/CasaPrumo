import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { databaseUrl, errorCodeOf, rolledBack } from "../db/helpers";

// S5 of the money-path review (migration 0032): `users.role` and `settings` are written only by
// the owner or the server, checked again in the database. A transaction scoped as anyone else is
// refused with 42501; without a scope (migrations, the seed, console commands such as
// owner:create, auth:set-password and starting-data) nothing is checked. A scope that says
// "owner" must name an active owner.
//
// S5b (migration 0033): an unscoped write from the app's own logins (members of casaprumo_app,
// not the tables' owner) is refused too, so a forgotten scope fails instead of passing as the
// server; the tables' owner (migrations, the seed, the owner's own SQL) is still not checked.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
afterAll(() => pool.end());

const DENIED = "42501";

async function scope(client: pg.PoolClient, role: string | null, personId: string | null) {
  await client.query(
    "select set_config('casaprumo.scope_role', $1, true), set_config('casaprumo.scope_user', $2, true)",
    [role ?? "", personId ?? ""],
  );
}

async function people(client: pg.PoolClient) {
  const add = async (name: string, role: string, status = "active") => {
    const { rows } = await client.query<{ id: string }>(
      "insert into users (name, email, role, status) values ($1, $2, $3, $4) returning id",
      [name, `${name.toLowerCase()}@guard.example`, role, status],
    );
    return rows[0]!.id;
  };
  return {
    owner: await add("Dono", "owner"),
    manager: await add("Gerente", "manager"),
    installer: await add("Mestre", "installer"),
  };
}

const insertSetting = (client: pg.PoolClient, key: string) =>
  errorCodeOf(client, "insert into settings (key, value) values ($1, '{}'::jsonb)", [key]);

describe("write guard on users and settings (migration 0032)", () => {
  it("lets an unscoped transaction write both, as the seed and the console commands do", () =>
    rolledBack(pool, async (client) => {
      const p = await people(client);
      expect(await insertSetting(client, "guard.none")).toBeNull();
      expect(
        await errorCodeOf(client, "update users set role = 'manager' where id = $1", [p.installer]),
      ).toBeNull();
      expect(
        await errorCodeOf(client, "update users set status = 'inactive' where id = $1", [p.owner]),
      ).toBeNull();
    }));

  it("refuses a manager's or an installer's transaction on roles and settings", () =>
    rolledBack(pool, async (client) => {
      const p = await people(client);
      await client.query("insert into settings (key, value) values ('guard.kept', '{}'::jsonb)");
      for (const [role, id] of [
        ["manager", p.manager],
        ["installer", p.installer],
        ["accountant", p.manager],
      ] as const) {
        await scope(client, role, id);
        expect(await insertSetting(client, `guard.${role}`)).toBe(DENIED);
        expect(
          await errorCodeOf(client, "update settings set value = '{\"x\":1}' where key = 'guard.kept'"),
        ).toBe(DENIED);
        expect(await errorCodeOf(client, "delete from settings where key = 'guard.kept'")).toBe(DENIED);
        expect(
          await errorCodeOf(client, "update users set role = 'manager' where id = $1", [p.installer]),
        ).toBe(DENIED);
        expect(
          await errorCodeOf(
            client,
            "insert into users (name, email, role) values ('Novo', 'novo@guard.example', 'installer')",
          ),
        ).toBe(DENIED);
        // Columns other than the role and the owner's status stay theirs to change (sign-in, 2FA, names).
        expect(
          await errorCodeOf(client, "update users set last_login_at = now() where id = $1", [id]),
        ).toBeNull();
      }
    }));

  it("refuses a scope that says owner for someone who is not the active owner", () =>
    rolledBack(pool, async (client) => {
      const p = await people(client);
      await scope(client, "owner", p.manager);
      expect(await insertSetting(client, "guard.fake")).toBe(DENIED);
      expect(
        await errorCodeOf(client, "update users set role = 'manager' where id = $1", [p.installer]),
      ).toBe(DENIED);
      await scope(client, null, null);
      await client.query("update users set status = 'inactive' where id = $1", [p.owner]);
      await scope(client, "owner", p.owner);
      expect(await insertSetting(client, "guard.inactive-owner")).toBe(DENIED);
    }));

  it("lets the owner change settings and staff roles, never to or from owner, and the server write settings", () =>
    rolledBack(pool, async (client) => {
      const p = await people(client);
      await scope(client, "owner", p.owner);
      expect(await insertSetting(client, "guard.owner")).toBeNull();
      expect(await errorCodeOf(client, "delete from settings where key = 'guard.owner'")).toBeNull();
      expect(
        await errorCodeOf(client, "update users set role = 'manager' where id = $1", [p.installer]),
      ).toBeNull();
      expect(
        await errorCodeOf(
          client,
          "insert into users (name, email, role, status) values ('Nova', 'nova@guard.example', 'installer', 'invited')",
        ),
      ).toBeNull();
      expect(await errorCodeOf(client, "update users set role = 'owner' where id = $1", [p.manager])).toBe(
        DENIED,
      );
      expect(
        await errorCodeOf(
          client,
          "insert into users (name, email, role) values ('Outro', 'outro@guard.example', 'owner')",
        ),
      ).toBe(DENIED);
      expect(await errorCodeOf(client, "update users set status = 'inactive' where id = $1", [p.owner])).toBe(
        DENIED,
      );

      await scope(client, "system", null);
      expect(await insertSetting(client, "guard.system")).toBeNull();
    }));

  it("refuses an unmarked write from the app role, lets a marked one and the tables' owner pass (S5b)", () =>
    rolledBack(pool, async (client) => {
      const p = await people(client);
      await client.query("insert into settings (key, value) values ('guard.kept', '{}'::jsonb)");
      await client.query("set local role casaprumo_app");
      await scope(client, null, null);
      expect(await insertSetting(client, "guard.unmarked")).toBe(DENIED);
      expect(await errorCodeOf(client, "delete from settings where key = 'guard.kept'")).toBe(DENIED);
      expect(
        await errorCodeOf(
          client,
          "insert into users (name, email, role) values ('Novo', 'novo2@guard.example', 'installer')",
        ),
      ).toBe(DENIED);
      expect(
        await errorCodeOf(client, "update users set role = 'manager' where id = $1", [p.installer]),
      ).toBe(DENIED);
      expect(
        await errorCodeOf(client, "update users set status = 'inactive' where id = $1", [p.installer]),
      ).toBe(DENIED);
      // Sign-in's own columns stay open: Better Auth writes some outside our transactions.
      expect(
        await errorCodeOf(client, "update users set last_login_at = now() where id = $1", [p.installer]),
      ).toBeNull();
      // Marked as the server, as the console commands now do: allowed.
      await scope(client, "system", null);
      expect(await insertSetting(client, "guard.system")).toBeNull();
      expect(
        await errorCodeOf(client, "update users set role = 'manager' where id = $1", [p.installer]),
      ).toBeNull();
      // The tables' owner, unscoped: allowed, as before.
      await client.query("reset role");
      await scope(client, null, null);
      expect(await insertSetting(client, "guard.owner_sql")).toBeNull();
    }));
});
