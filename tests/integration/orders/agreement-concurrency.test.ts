import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { saoPauloDay } from "@/features/orders/agreement-form";
import { withAudit, type AuditContext } from "@/server/audit";
import { JobFlowError } from "@/server/installer/errors";
import { runJobCommand } from "@/server/installer/service";
import { AgreementError, agreeOrder, changeAgreedAmount, changeTeam } from "@/server/orders/agreement";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";

// B1a under real concurrency: every call is its own committed transaction on the
// app login, as two devices (or a device and an installer's phone) would make
// them. Only the locks keep the outcome whole: one agreement, a visit that
// either changes hands or starts (never both, never a deadlock), an amount
// that either changes before Finish or is refused after it. A scratch
// database, dropped at the end, because these transactions commit.

const name = `casaprumo_b1a_${randomBytes(4).toString("hex")}`;
const scratchUrl = (base: string) => {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
};

const ownerPool = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let scratchOwner: pg.Pool;
let scratchApp: pg.Pool;
let manager: string;
let ownerId: string;
let installerA: string;
let installerB: string;

const web = (actorId: string): AuditContext => ({
  actorType: "user",
  actorId,
  actorRole: "manager",
  channel: "web",
});
const phone = (actorId: string): AuditContext => ({
  actorType: "user",
  actorId,
  actorRole: "installer",
  channel: "phone",
});
const bank = () => new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });

const outcome = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof AgreementError || error instanceof JobFlowError) return error.code;
    throw error;
  }
};

const one = async <T>(text: string, values: unknown[] = []) =>
  (await scratchOwner.query(text, values)).rows[0] as T;

/** A fresh order in «Смета отправлена» without a quote. */
const newOrder = async () =>
  one<{ id: string; number: number }>(
    `insert into orders (client_id, city_id, title, status)
     select c.id, c.city_id, 'Cortina', 'quote_sent' from clients c where c.city_id is not null order by c.name limit 1
     returning id, number`,
  );
const label = (n: number) => `#${String(n).padStart(4, "0")}`;

/** An agreed order of installer A for today, its visit as given. */
async function agreedOrder(ready: boolean) {
  const order = await newOrder();
  await scratchOwner.query(
    `update orders set status = 'job_scheduled', final_amount_cents = 45000 where id = $1`,
    [order.id],
  );
  await scratchOwner.query(
    `insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 10000)`,
    [order.id, installerA],
  );
  const job = await one<{ id: string }>(
    ready
      ? `insert into jobs (order_id, installer_id, scheduled_at, started_at, checklist, photos_after)
         values ($1, $2, now(), now() - interval '1 hour', '["vacuum","floorProtection","photos"]', 2) returning id`
      : `insert into jobs (order_id, installer_id, scheduled_at) values ($1, $2, now()) returning id`,
    [order.id, installerA],
  );
  return { ...order, jobId: job.id };
}

beforeAll(async () => {
  await ownerPool.query(`create database ${name}`);
  scratchOwner = new pg.Pool({ connectionString: scratchUrl(databaseUrl()), max: 2 });
  scratchOwner.on("error", () => {});
  const owner = drizzle({ client: scratchOwner, schema });
  await migrate(owner, { migrationsFolder: "drizzle" });
  await owner.transaction(async (tx) => {
    await seedDemo(tx);
  });
  // The demo leaves one job of its day running; installer A starts from an idle day.
  await scratchOwner.query(
    `update jobs set finished_at = started_at + interval '2 hours' where started_at is not null and finished_at is null`,
  );
  manager = (
    await one<{ id: string }>(
      `insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', 'manager', 'active') returning id`,
    )
  ).id;
  ownerId = (
    await one<{ id: string }>(`select id from users where role = 'owner' and status = 'active' limit 1`)
  ).id;
  installerA = (
    await one<{ id: string }>(
      `select id from users where role = 'installer' and status = 'active' order by email limit 1`,
    )
  ).id;
  installerB = (
    await one<{ id: string }>(
      `insert into users (name, email, role, status) values ('Mestre Dois', 'mestre.dois@test.example', 'installer', 'active') returning id`,
    )
  ).id;
  scratchApp = new pg.Pool({ connectionString: scratchUrl(appDatabaseUrl()), max: 8 });
  scratchApp.on("error", () => {});
}, 120_000);

afterAll(async () => {
  await scratchApp?.end();
  await scratchOwner?.end();
  await ownerPool.query(`drop database if exists ${name} with (force)`);
  await ownerPool.end();
});

describe("«Клиент согласился» under concurrency (B1a)", () => {
  it("six devices agreeing one order at once make one agreement and one visit", async () => {
    const app = drizzle({ client: scratchApp, schema });
    const order = await newOrder();
    const draft = {
      quoteId: null,
      amountCents: 30_000,
      amountReason: "Combinado por telefone",
      team: [{ userId: installerA, shareBp: 10_000 }],
      visitDate: saoPauloDay(new Date()),
      visitTime: "16:00",
    };
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        outcome(
          withAudit(app, web(ownerId), (tx, audit) =>
            agreeOrder(tx, audit, ownerId, { orderNumber: label(order.number), draft }),
          ),
        ),
      ),
    );
    expect(results.filter((r) => r === "saved")).toHaveLength(1);
    expect(results.filter((r) => r === "ALREADY_AGREED")).toHaveLength(5);
    expect(await one(`select count(*)::int as n from jobs where order_id = $1`, [order.id])).toEqual({
      n: 1,
    });
    expect(
      await one(`select count(*)::int as n from order_installers where order_id = $1`, [order.id]),
    ).toEqual({ n: 1 });
    expect(
      await one(
        `select count(*)::int as n from audit_events where entity_id = $1 and summary_ru like '%клиент согласился на%'`,
        [order.id],
      ),
    ).toEqual({ n: 1 });
  });

  it("a change of installers and the installer's Start on the same visit: one of them, never both", async () => {
    const app = drizzle({ client: scratchApp, schema });
    const seen = new Set<string>();
    for (let round = 0; round < 6; round += 1) {
      const order = await agreedOrder(false);
      const [team, start] = await Promise.all([
        outcome(
          withAudit(app, web(manager), (tx, audit) =>
            changeTeam(tx, audit, manager, {
              orderNumber: label(order.number),
              expected: [{ userId: installerA, shareBp: 10_000 }],
              team: [{ userId: installerB, shareBp: 10_000 }],
            }),
          ),
        ),
        outcome(
          runJobCommand(app, phone(installerA), { role: "installer", personId: installerA }, order.jobId, {
            type: "start",
          }),
        ),
      ]);
      seen.add(`${team}/${start}`);
      const job = await one<{ installer_id: string; started: boolean }>(
        `select installer_id, started_at is not null as started from jobs where id = $1`,
        [order.jobId],
      );
      if (team === "saved") {
        expect(start).toBe("JOB_NOT_FOUND");
        expect(job).toEqual({ installer_id: installerB, started: false });
      } else {
        expect([team, start]).toEqual(["JOB_STARTED", "saved"]);
        expect(job).toEqual({ installer_id: installerA, started: true });
        // Back to an idle day for the next round.
        await scratchOwner.query(`update jobs set finished_at = now() where id = $1`, [order.jobId]);
      }
    }
    expect([...seen].every((s) => s === "saved/JOB_NOT_FOUND" || s === "JOB_STARTED/saved")).toBe(true);
  });

  it("an amount change and Finish at once: the Pix asks the amount that was in force", async () => {
    const app = drizzle({ client: scratchApp, schema });
    for (let round = 0; round < 4; round += 1) {
      const order = await agreedOrder(true);
      const [change, finish] = await Promise.all([
        outcome(
          withAudit(app, web(ownerId), (tx, audit) =>
            changeAgreedAmount(tx, audit, ownerId, {
              orderNumber: label(order.number),
              expectedCents: 45_000,
              amountCents: 52_000,
              reason: "Mais um varão",
            }),
          ),
        ),
        runJobCommand(
          app,
          phone(installerA),
          { role: "installer", personId: installerA },
          order.jobId,
          { type: "finish" },
          undefined,
          bank(),
        ),
      ]);
      const total = change === "saved" ? 52_000 : 45_000;
      if (change !== "saved") expect(change).toBe("NOT_ALLOWED");
      expect(finish.billing).toMatchObject({ amountCents: total, totalCents: total });
      expect(
        await one(`select final_amount_cents::int as cents from orders where id = $1`, [order.id]),
      ).toEqual({
        cents: total,
      });
    }
  });
});
