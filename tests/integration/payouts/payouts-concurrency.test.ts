import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { setRowScope, systemScope } from "@/server/access/rows";
import { systemContext, withAudit } from "@/server/audit";
import { accrueOrderPayouts } from "@/server/payouts/accrual";
import { payInstallerPayout, PayoutError, setPayModel, undoInstallerPayout } from "@/server/payouts/payouts";
import { localDate } from "@/server/repositories/db/shared";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";

// B-47 B2 under real concurrency: the owner pays an installer's month while an
// order of that month is paid (its accrual adds to the same payout), or pays
// and undoes at once. Each request is its own committed transaction on the app
// login, so only the row locks keep the books right: the payout's amount always
// equals its expense, and an accrual never lands in a month already paid.

const name = `casaprumo_b2_${randomBytes(4).toString("hex")}`;
const scratchUrl = (base: string) => {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
};

const ownerPool = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let scratchOwner: pg.Pool;
let scratchApp: pg.Pool;
let ownerId = "";
let clientId = "";
let cityId = "";

beforeAll(async () => {
  await ownerPool.query(`create database ${name}`);
  scratchOwner = new pg.Pool({ connectionString: scratchUrl(databaseUrl()), max: 2 });
  scratchOwner.on("error", () => {});
  const owner = drizzle({ client: scratchOwner, schema });
  await migrate(owner, { migrationsFolder: "drizzle" });
  await owner.transaction(async (tx) => {
    await seedDemo(tx);
    ownerId = (
      await tx.execute<{ id: string }>(
        sql`insert into users (name, email, role, status) values ('Dona Paralela', 'dona.b2@test.example', 'owner', 'active') returning id`,
      )
    ).rows[0]!.id;
    const [client] = (
      await tx.execute<{ id: string; city_id: string }>(
        sql`select id, city_id from clients where city_id is not null order by name limit 1`,
      )
    ).rows;
    clientId = client!.id;
    cityId = client!.city_id;
  });
  scratchApp = new pg.Pool({ connectionString: scratchUrl(appDatabaseUrl()), max: 8 });
  scratchApp.on("error", () => {});
}, 120_000);

afterAll(async () => {
  await scratchApp?.end();
  await scratchOwner?.end();
  await ownerPool.query(`drop database if exists ${name} with (force)`);
  await ownerPool.end();
});

let seq = 0;
/** A new installer with 40 % of each job since 01/01/2026. */
async function installer(): Promise<string> {
  seq += 1;
  const { rows } = await scratchOwner.query<{ id: string }>(
    `insert into users (name, email, role, status) values ($1, $2, 'installer', 'active') returning id`,
    [`Mestre ${seq}`, `mestre.b2.${seq}@test.example`],
  );
  await scratchOwner.query(
    `insert into pay_models (user_id, type, params, effective_from) values ($1, 'pct_of_job', '{"share_bp": 4000}', '2026-01-01')`,
    [rows[0]!.id],
  );
  return rows[0]!.id;
}

/** An order of R$ 450,00 marked paid now (how it was paid does not matter here), the installer on it alone. */
async function paidOrder(userId: string): Promise<{ id: string; number: number }> {
  const { rows } = await scratchOwner.query<{ id: string; number: number }>(
    `insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at, paid_override_by, paid_override_reason)
     values ($1, $2, 'Persiana no quarto', 'paid', 45000, now(), $3, 'Pago em dinheiro') returning id, number`,
    [clientId, cityId, ownerId],
  );
  await scratchOwner.query(
    `insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 10000)`,
    [rows[0]!.id, userId],
  );
  return rows[0]!;
}

const accrue = (order: { id: string; number: number }) =>
  withAudit(drizzle({ client: scratchApp, schema }), systemContext("job"), async (tx, audit) => {
    await setRowScope(tx, systemScope);
    await tx.execute(sql`select id from orders where id = ${order.id} for update`);
    return accrueOrderPayouts(tx, audit, {
      id: order.id,
      number: order.number,
      finalAmountCents: 45_000,
      paidAt: new Date(),
    });
  });

const ctx = { actorType: "user", actorRole: "owner", channel: "web" } as const;
const outcome = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof PayoutError) return error.code;
    throw error;
  }
};
const pay = (payoutId: string, expected: number) =>
  withAudit(drizzle({ client: scratchApp, schema }), { ...ctx, actorId: ownerId }, (tx, audit) =>
    payInstallerPayout(tx, audit, ownerId, {
      payoutId,
      expectedAmountCents: expected,
      method: "pix",
      paidOn: localDate(new Date()),
    }),
  );

const payoutsOf = async (userId: string) =>
  (
    await scratchOwner.query<{ id: string; amount: string; status: string; expense: string | null }>(
      `select p.id, p.amount_cents::text as amount, p.status,
              (select l.amount_cents::text from ledger_entries l where l.payout_id = p.id and l.deleted_at is null) as expense
         from payouts p where p.user_id = $1 order by p.period_start`,
      [userId],
    )
  ).rows;

describe("installer payouts under concurrent requests (B-47 B2)", () => {
  it("a payout and an accrual of the same month at once, many rounds: the expense always equals the payout, nothing is lost", async () => {
    for (let round = 0; round < 15; round += 1) {
      const userId = await installer();
      await accrue(await paidOrder(userId));
      const [first] = await payoutsOf(userId);
      expect(first).toMatchObject({ amount: "18000", status: "due" });
      const second = await paidOrder(userId);
      const [paid, accrued] = await Promise.all([
        outcome(pay(first!.id, 18_000)),
        (async () => {
          await new Promise((r) => setTimeout(r, round % 4));
          return outcome(accrue(second));
        })(),
      ]);
      expect(accrued).toBe("saved");
      expect(["saved", "STALE"]).toContain(paid);
      const list = await payoutsOf(userId);
      // Every paid payout has its one expense of the same amount; R$ 360,00 accrued in all.
      for (const p of list) if (p.status === "paid") expect(p.expense).toBe(p.amount);
      expect(list.reduce((s, p) => s + Number(p.amount), 0)).toBe(36_000);
      if (paid === "saved")
        expect(list.map((p) => [p.status, p.amount])).toEqual([
          ["paid", "18000"],
          ["due", "18000"],
        ]);
      else expect(list.map((p) => [p.status, p.amount])).toEqual([["due", "36000"]]);
    }
  }, 60_000);

  it("a new percentage from today while an order is paid today, many rounds: the pay accrued always uses the model the margin counts", async () => {
    const today = localDate(new Date());
    const results = new Set<string>();
    for (let round = 0; round < 15; round += 1) {
      const userId = await installer();
      const order = await paidOrder(userId);
      const save = () =>
        withAudit(drizzle({ client: scratchApp, schema }), { ...ctx, actorId: ownerId }, (tx, audit) =>
          setPayModel(tx, audit, ownerId, { userId, shareBp: 5_000, effectiveFrom: today }),
        );
      const [saved, accrued] = await Promise.all([
        outcome(save()),
        (async () => {
          await new Promise((r) => setTimeout(r, round % 4));
          return outcome(accrue(order));
        })(),
      ]);
      expect(accrued).toBe("saved");
      expect(["saved", "IN_USE"]).toContain(saved);
      results.add(saved);
      // The model the nightly margin takes for today's order is the one the accrual used.
      const { rows } = await scratchOwner.query<{ accrued: number; in_force: number }>(
        `select a.rate_bp as accrued,
                (select (m.params ->> 'share_bp')::int from pay_models m
                  where m.user_id = $1 and m.effective_from <= $2 order by m.effective_from desc limit 1) as in_force
           from payout_accruals a where a.order_id = $3`,
        [userId, today, order.id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.accrued).toBe(rows[0]!.in_force);
    }
    // Both orders of events happened at least once is likely but not certain; either one is right.
    expect(results.size).toBeGreaterThan(0);
  }, 60_000);

  it("two payouts of the same month at once: one pays with one expense, the other is refused", async () => {
    const userId = await installer();
    await accrue(await paidOrder(userId));
    const [payout] = await payoutsOf(userId);
    const results = await Promise.all([outcome(pay(payout!.id, 18_000)), outcome(pay(payout!.id, 18_000))]);
    expect(results.sort()).toEqual(["NOT_DUE", "saved"]);
    const { rows } = await scratchOwner.query(`select 1 from ledger_entries where payout_id = $1`, [
      payout!.id,
    ]);
    expect(rows).toHaveLength(1);
  });

  it("two undos of the same payout at once: one undoes it, the other is refused", async () => {
    const userId = await installer();
    await accrue(await paidOrder(userId));
    const [payout] = await payoutsOf(userId);
    await pay(payout!.id, 18_000);
    const undo = () =>
      withAudit(drizzle({ client: scratchApp, schema }), { ...ctx, actorId: ownerId }, (tx, audit) =>
        undoInstallerPayout(tx, audit, ownerId, { payoutId: payout!.id, reason: "Pix devolvido" }),
      );
    const results = await Promise.all([outcome(undo()), outcome(undo())]);
    expect(results.sort()).toEqual(["NOT_DUE", "saved"]);
    expect(await payoutsOf(userId)).toEqual([expect.objectContaining({ status: "due", expense: null })]);
  });
});
