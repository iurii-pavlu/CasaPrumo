import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { systemContext, withAudit } from "@/server/audit";
import { bookPix } from "@/server/payments/booking";
import { matchUnmatchedPix, PixMatchError } from "@/server/payments/match";
import { reconcileReceivedPix } from "@/server/payments/reconcile";
import type { PixProvider, ReceivedPix } from "@/server/payments/types";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";

// B-24 under real concurrency: the bank repeats one Pix in parallel deliveries (webhook retries,
// the reconcile job at the same moment) and a second Pix hits the same QR. Each delivery is its
// own committed transaction on the app login, so only the database (the EndToEndId lock, the
// unique indexes, the order and payout row locks) keeps the books right. A scratch database,
// dropped at the end, because these transactions commit.

const name = `casaprumo_b24_${randomBytes(4).toString("hex")}`;
const scratchUrl = (base: string) => {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
};

const ownerPool = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let scratchOwner: pg.Pool;
let scratchApp: pg.Pool;

const ORDER_CENTS = 45_000;
const TXID = "b24concurrency0000000000000001";

let orderId = "";
let installerId = "";

beforeAll(async () => {
  await ownerPool.query(`create database ${name}`);
  scratchOwner = new pg.Pool({ connectionString: scratchUrl(databaseUrl()), max: 2 });
  // The drop at the end ends any idle connection left; that is expected.
  scratchOwner.on("error", () => {});
  const owner = drizzle({ client: scratchOwner, schema });
  await migrate(owner, { migrationsFolder: "drizzle" });
  await owner.transaction(async (tx) => {
    await seedDemo(tx);
    installerId = (
      await tx.execute<{ id: string }>(
        sql`insert into users (name, email, role, status) values ('Mestre Paralelo', 'mestre.paralelo@test.example', 'installer', 'active') returning id`,
      )
    ).rows[0].id;
    orderId = (
      await tx.execute<{ id: string }>(
        sql`insert into orders (client_id, city_id, title, status, final_amount_cents)
            select c.id, c.city_id, 'Persiana no quarto', 'awaiting_payment', ${ORDER_CENTS}
            from clients c where c.city_id is not null order by c.name limit 1
            returning id`,
      )
    ).rows[0].id;
    await tx.execute(
      sql`insert into order_installers (order_id, user_id, share_bp) values (${orderId}, ${installerId}, 10000)`,
    );
    await tx.execute(
      sql`insert into pay_models (user_id, type, params, effective_from)
          values (${installerId}, 'pct_of_job', '{"share_bp": 4000}'::jsonb, '2026-01-01')`,
    );
    await tx.execute(
      sql`insert into pix_charges (order_id, txid, amount_cents, expires_at, provider)
          values (${orderId}, ${TXID}, ${ORDER_CENTS}, now() + interval '1 hour', 'mock')`,
    );
  });
  scratchApp = new pg.Pool({ connectionString: scratchUrl(appDatabaseUrl()), max: 12 });
  scratchApp.on("error", () => {});
}, 120_000);

afterAll(async () => {
  await scratchApp?.end();
  await scratchOwner?.end();
  await ownerPool.query(`drop database if exists ${name} with (force)`);
  await ownerPool.end();
});

const pixOf = (e2eSuffix: string): ReceivedPix => ({
  e2eId: `E00000000202612201500${e2eSuffix}`,
  txid: TXID,
  amountCents: ORDER_CENTS,
  paidAt: new Date(),
  pixKey: "mock-pix-key@casaprumo.invalid",
  payerInfo: null,
  payerNameMasked: "Lia M.",
  refunds: [],
});

describe("Pix booking under concurrent deliveries (B-24)", () => {
  it("books a Pix repeated in parallel once, and a second Pix on the same QR goes to the inbox", async () => {
    const app = drizzle({ client: scratchApp, schema });
    const ctx = systemContext("webhook");
    const meta = { provider: "mock", source: "webhook" } as const;
    const same = pixOf("PARALLEL001");
    const other = pixOf("PARALLEL002");
    const outcomes = await Promise.all([
      ...Array.from({ length: 8 }, () => bookPix(app, ctx, same, meta)),
      bookPix(app, ctx, other, meta),
    ]);

    const kinds = outcomes.map((o) => o.kind).sort();
    expect(kinds).toEqual([
      "booked",
      "duplicate",
      "duplicate",
      "duplicate",
      "duplicate",
      "duplicate",
      "duplicate",
      "duplicate",
      "unmatched",
    ]);

    const { rows } = await scratchOwner.query<{
      matched: string;
      unmatched: string;
      income: string;
      accruals: string;
      payout: string | null;
      status: string;
      charge: string;
    }>(
      `select (select count(*) from payments where order_id = $1) as matched,
              (select count(*) from unmatched_payments u join payments p on p.id = u.payment_id
                where p.e2e_id like 'E00000000202612201500PARALLEL%') as unmatched,
              (select count(*) from ledger_entries l join payments p on p.id = l.payment_id
                where l.type = 'income' and p.e2e_id like 'E00000000202612201500PARALLEL%') as income,
              (select count(*) from payout_accruals where order_id = $1) as accruals,
              (select sum(amount_cents)::text from payouts where user_id = $2) as payout,
              (select status from orders where id = $1) as status,
              (select status from pix_charges where txid = $3) as charge`,
      [orderId, installerId, TXID],
    );
    expect(rows[0]).toEqual({
      matched: "1",
      unmatched: "1",
      income: "2",
      accruals: "1",
      payout: "18000",
      status: "paid",
      charge: "paid",
    });
  });

  it("a reconcile run and webhooks of the same Pix at the same moment book it once (B-25a)", async () => {
    const app = drizzle({ client: scratchApp, schema });
    const TXID2 = "b25aconcurrency000000000000001";
    const { rows: made } = await scratchOwner.query<{ id: string }>(
      `insert into orders (client_id, city_id, title, status, final_amount_cents)
       select client_id, city_id, 'Cortina na sala', 'awaiting_payment', $1 from orders where id = $2
       returning id`,
      [ORDER_CENTS, orderId],
    );
    const order2 = made[0].id;
    await scratchOwner.query(
      `insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 10000)`,
      [order2, installerId],
    );
    await scratchOwner.query(
      `insert into pix_charges (order_id, txid, amount_cents, expires_at, provider)
       values ($1, $2, $3, now() + interval '1 hour', 'mock')`,
      [order2, TXID2, ORDER_CENTS],
    );
    const pix: ReceivedPix = { ...pixOf("RECONCILE01"), txid: TXID2 };
    // The bank lists the Pix to the reconcile; the webhook brings the same Pix three times meanwhile.
    const bank = {
      name: "mock",
      listReceivedPix: async () => ({ payments: [pix], page: 0, pageCount: 1 }),
    } as unknown as PixProvider;
    const window = { from: new Date(Date.now() - 60_000), to: new Date(Date.now() + 60_000) };
    const [reconciled, ...hooks] = await Promise.all([
      reconcileReceivedPix(app, bank, window),
      ...Array.from({ length: 3 }, () =>
        bookPix(app, systemContext("webhook"), pix, { provider: "mock", source: "webhook" }),
      ),
    ]);
    const booked = [...reconciled.booked.map((b) => b.outcome.kind), ...hooks.map((h) => h.kind)].filter(
      (k) => k === "booked",
    );
    expect(booked).toEqual(["booked"]);

    const { rows } = await scratchOwner.query<{
      payments: string;
      income: string;
      accruals: string;
      status: string;
    }>(
      `select (select count(*) from payments where e2e_id = $2) as payments,
              (select count(*) from ledger_entries l join payments p on p.id = l.payment_id where p.e2e_id = $2) as income,
              (select count(*) from payout_accruals where order_id = $1) as accruals,
              (select status from orders where id = $1) as status`,
      [order2, pix.e2eId],
    );
    expect(rows[0]).toEqual({ payments: "1", income: "1", accruals: "1", status: "paid" });
  });

  it("two owners' clicks and a late webhook on one inbox Pix link it once, to one order (B-25c)", async () => {
    const app = drizzle({ client: scratchApp, schema });
    const newOrder = async (title: string) =>
      (
        await scratchOwner.query<{ id: string }>(
          `insert into orders (client_id, city_id, title, status, final_amount_cents)
           select client_id, city_id, $1, 'awaiting_payment', $2 from orders where id = $3
           returning id`,
          [title, ORDER_CENTS, orderId],
        )
      ).rows[0].id;
    const orderC = await newOrder("Persiana na cozinha");
    const orderD = await newOrder("Persiana no escritório");
    const ownerId = (
      await scratchOwner.query<{ id: string }>(
        `select id from users where role = 'owner' and status = 'active' order by created_at limit 1`,
      )
    ).rows[0].id;

    // A Pix to the key: it lands in the inbox.
    const pix: ReceivedPix = { ...pixOf("MATCHRACE01"), txid: null, amountCents: 20_000 };
    const booked = await bookPix(app, systemContext("webhook"), pix, { provider: "mock", source: "webhook" });
    expect(booked.kind).toBe("unmatched");
    const { rows: inbox } = await scratchOwner.query<{ id: string }>(
      `select u.id from unmatched_payments u join payments p on p.id = u.payment_id where p.e2e_id = $1`,
      [pix.e2eId],
    );

    // No order here has a QR, so the bank is never asked.
    const bank = {} as PixProvider;
    const matchTo = (order: string) =>
      withAudit(
        app,
        { actorType: "user", actorId: ownerId, actorRole: "owner", channel: "web" },
        (tx, audit) =>
          matchUnmatchedPix(tx, audit, bank, ownerId, {
            unmatchedId: inbox[0].id,
            orderId: order,
            expectedDueCents: ORDER_CENTS,
          }),
      ).then(
        () => "matched",
        (error: unknown) => (error instanceof PixMatchError ? error.code : Promise.reject(error)),
      );
    const results = await Promise.all([
      matchTo(orderC),
      matchTo(orderD),
      matchTo(orderC),
      bookPix(app, systemContext("webhook"), pix, { provider: "mock", source: "webhook" }).then(
        (o) => o.kind,
      ),
    ]);
    expect(results.slice(0, 3).sort()).toEqual(["ALREADY_MATCHED", "ALREADY_MATCHED", "matched"]);
    expect(results[3]).toBe("duplicate");

    const { rows } = await scratchOwner.query<{
      payments: string;
      order_id: string;
      income: string;
      income_order: string;
      open: string;
      partial: string;
    }>(
      `select (select count(*) from payments where e2e_id = $1) as payments,
              (select order_id::text from payments where e2e_id = $1) as order_id,
              (select count(*) from ledger_entries l join payments p on p.id = l.payment_id where p.e2e_id = $1) as income,
              (select l.order_id::text from ledger_entries l join payments p on p.id = l.payment_id where p.e2e_id = $1) as income_order,
              (select count(*) from unmatched_payments u join payments p on p.id = u.payment_id
                where p.e2e_id = $1 and u.resolved_at is null) as open,
              (select count(*) from orders where id in ($2, $3) and status = 'partially_paid') as partial`,
      [pix.e2eId, orderC, orderD],
    );
    expect(rows[0]).toMatchObject({ payments: "1", income: "1", open: "0", partial: "1" });
    expect(rows[0].income_order).toBe(rows[0].order_id);
    expect([orderC, orderD]).toContain(rows[0].order_id);
  });
});
