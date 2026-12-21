import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Database } from "@/db/client";
import * as schema from "@/db/schema";
import { verifyAuditChain } from "@/server/audit";
import { createFirstOwner } from "@/server/auth/admin";
import { verifyPassword } from "@/server/auth/password";
import { assertAppRole } from "@/server/db";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";

// B-45: the first owner of a new installation (`owner:create`), on a fresh database as the app's
// own login, as on a new server. A scratch database, because there must be no owner yet.

const scratch = `casaprumo_owner_${randomBytes(4).toString("hex")}`;
const withDb = (url: string, name: string) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};
const admin = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let ownerDb: Database;
let appDb: Database;
const PASSWORD = "senha-forte-do-dono";

beforeAll(async () => {
  await admin.query(`create database ${scratch}`);
  ownerDb = createDb(withDb(databaseUrl(), scratch), 2);
  await migrate(ownerDb, { migrationsFolder: "drizzle" });
  appDb = createDb(withDb(appDatabaseUrl(), scratch), 2);
  await assertAppRole(appDb);
}, 60_000);

afterAll(async () => {
  for (const pool of [appDb?.$client, ownerDb?.$client]) pool?.on("error", () => {});
  await appDb?.$client.end();
  await ownerDb?.$client.end();
  await admin.query(`drop database if exists ${scratch} with (force)`);
  await admin.end();
});

describe("createFirstOwner", () => {
  it("refuses a short password, a wrong address or name, and writes nothing", async () => {
    const base = {
      name: "Iurii Pavlu",
      email: "iurii@casaprumo.example",
      password: PASSWORD,
      locale: "ru" as const,
    };
    expect(await createFirstOwner(appDb, { ...base, password: "curta" })).toEqual({
      status: "weak_password",
    });
    expect(await createFirstOwner(appDb, { ...base, email: "not-an-address" })).toEqual({
      status: "bad_email",
    });
    expect(await createFirstOwner(appDb, { ...base, name: " " })).toEqual({ status: "bad_name" });
    expect(await ownerDb.select().from(schema.users)).toEqual([]);
  });

  it("makes one active owner with the password, journalled, and only once", async () => {
    const created = await createFirstOwner(appDb, {
      name: "  Iurii   Pavlu ",
      email: " Iurii@CasaPrumo.example ",
      password: PASSWORD,
      locale: "pt-BR",
    });
    expect(created).toMatchObject({ status: "ok", name: "Iurii Pavlu", email: "iurii@casaprumo.example" });
    const [user] = await ownerDb.select().from(schema.users);
    expect(user).toMatchObject({
      name: "Iurii Pavlu",
      email: "iurii@casaprumo.example",
      role: "owner",
      status: "active",
      locale: "pt-BR",
      totpEnabled: false,
    });
    const [account] = await ownerDb
      .select()
      .from(schema.authAccounts)
      .where(and(eq(schema.authAccounts.userId, user.id), eq(schema.authAccounts.providerId, "credential")));
    expect(await verifyPassword({ hash: account.password!, password: PASSWORD })).toBe(true);
    const journal = await ownerDb
      .select()
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, "owner_created"));
    expect(journal).toHaveLength(1);
    expect(journal[0]).toMatchObject({ entityId: user.id, section: "auth" });
    expect((await verifyAuditChain(ownerDb)).ok).toBe(true);

    // A second owner, or the same address again: refused, nothing written.
    expect(
      await createFirstOwner(appDb, {
        name: "Outra Pessoa",
        email: "outra@casaprumo.example",
        password: PASSWORD,
        locale: "ru",
      }),
    ).toEqual({ status: "owner_exists" });
    expect(await ownerDb.select().from(schema.users)).toHaveLength(1);
  });

  it("lets only one of two consoles at the same moment make the owner", async () => {
    await ownerDb.delete(schema.authAccounts);
    await ownerDb.delete(schema.users);
    const results = await Promise.all(
      ["a", "b"].map((who) =>
        createFirstOwner(appDb, {
          name: `Dono ${who}`,
          email: `${who}@casaprumo.example`,
          password: PASSWORD,
          locale: "ru",
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual(["ok", "owner_exists"]);
    expect(await ownerDb.select().from(schema.users)).toHaveLength(1);
  });
});
