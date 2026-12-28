import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import type { LeadDraft } from "@/features/orders/new-lead";
import { withAudit, type AuditContext } from "@/server/audit";
import { changeClientPhone, ClientPhoneError } from "@/server/clients/phone";
import { intakeLead } from "@/server/leads/intake";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";

// C-29 under real concurrency: every call is its own committed transaction on
// the app login, as two devices would make them. A scratch database, dropped at
// the end, because these transactions commit.

const name = `casaprumo_c29_${randomBytes(4).toString("hex")}`;
const scratchUrl = (base: string) => {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
};

const ownerPool = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let scratchOwner: pg.Pool;
let scratchApp: pg.Pool;
let manager: string;

const web = (actorId: string): AuditContext => ({
  actorType: "user",
  actorId,
  actorRole: "manager",
  channel: "web",
});

interface ClientRow {
  id: string;
  name: string;
  phone: string;
  updated_at: Date;
}
const clients = async (): Promise<ClientRow[]> =>
  (
    await scratchOwner.query<ClientRow>(
      `select id, name, phone_e164 as phone, updated_at from clients where deleted_at is null order by name, id`,
    )
  ).rows;

const outcome = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof ClientPhoneError) return error.code;
    throw error;
  }
};

const change = (client: ClientRow, phone: string) =>
  withAudit(drizzle({ client: scratchApp, schema }), web(manager), (tx, audit) =>
    changeClientPhone(tx, audit, manager, {
      clientId: client.id,
      phone,
      version: client.updated_at.toISOString(),
    }),
  );

const leadDraft = (phone: string): LeadDraft => ({
  phone,
  name: "Contato Novo",
  cityId: "blumenau",
  district: "",
  task: "Cortina no quarto",
  source: "other",
  campaignCode: "",
  consent: false,
});

beforeAll(async () => {
  await ownerPool.query(`create database ${name}`);
  scratchOwner = new pg.Pool({ connectionString: scratchUrl(databaseUrl()), max: 2 });
  scratchOwner.on("error", () => {});
  const owner = drizzle({ client: scratchOwner, schema });
  await migrate(owner, { migrationsFolder: "drizzle" });
  await owner.transaction(async (tx) => {
    await seedDemo(tx);
  });
  manager = (
    await scratchOwner.query<{ id: string }>(
      `insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', 'manager', 'active') returning id`,
    )
  ).rows[0]!.id;
  scratchApp = new pg.Pool({ connectionString: scratchUrl(appDatabaseUrl()), max: 8 });
  scratchApp.on("error", () => {});
}, 120_000);

afterAll(async () => {
  await scratchApp?.end();
  await scratchOwner?.end();
  await ownerPool.query(`drop database if exists ${name} with (force)`);
  await ownerPool.end();
});

describe("a client's phone under concurrency (C-29)", () => {
  it("six devices changing one client at once: one number stays, five look again", async () => {
    const [client] = await clients();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => outcome(change(client!, `(47) 98888-100${i}`))),
    );
    expect(results.filter((r) => r === "saved")).toHaveLength(1);
    expect(results.filter((r) => r === "STALE")).toHaveLength(5);
    const { rows } = await scratchOwner.query(
      `select count(*)::int as n from audit_events where entity_type = 'client' and entity_id = $1`,
      [client!.id],
    );
    expect(rows[0]).toEqual({ n: 1 });
  });

  it("two clients given the same number at once: one has it, the other is refused by name", async () => {
    const [, a, b] = await clients();
    const results = await Promise.all([
      outcome(change(a!, "(47) 98888-2000")),
      outcome(change(b!, "(47) 98888-2000")),
    ]);
    expect([...results].sort()).toEqual(["PHONE_TAKEN", "saved"]);
    expect((await clients()).filter((c) => c.phone === "+5547988882000")).toHaveLength(1);
  });

  it("a number taken in a transaction still open is refused once it commits, naming the client", async () => {
    const [, , , a, b] = await clients();
    const other = await scratchOwner.connect();
    try {
      await other.query("begin");
      await other.query(`update clients set phone_e164 = '+5547988883000' where id = $1`, [a!.id]);
      // Not visible yet, so only the unique key can refuse it.
      const waiting = change(b!, "(47) 98888-3000").then(
        () => null,
        (error: unknown) => error,
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      await other.query("commit");
      expect(await waiting).toMatchObject({ code: "PHONE_TAKEN", takenBy: a!.name });
    } finally {
      other.release();
    }
    expect((await clients()).find((c) => c.id === b!.id)!.phone).toBe(b!.phone);
  });

  it("a lead from the old number while the phone changes makes a new client, never an error", async () => {
    const [, , , , , client] = await clients();
    const other = await scratchOwner.connect();
    try {
      await other.query("begin");
      await other.query(`update clients set phone_e164 = '+5547988884000' where id = $1`, [client!.id]);
      const waiting = withAudit(drizzle({ client: scratchApp, schema }), web(manager), (tx, audit) =>
        intakeLead(tx, audit, manager, leadDraft(client!.phone)),
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      await other.query("commit");
      const saved = await waiting;
      expect(saved.isNewClient).toBe(true);
      expect(saved.clientId).not.toBe(client!.id);
    } finally {
      other.release();
    }
  });
});
