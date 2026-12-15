import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { databaseUrl, errorCodeOf, rolledBack } from "./helpers";

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
afterAll(() => pool.end());

const part3a = [
  "ledger_entries",
  "partner_commissions",
  "pay_models",
  "payments",
  "payout_accruals",
  "payouts",
  "pix_charges",
  "unmatched_payments",
];
/** Corrected, never removed (migration 0006). */
const noDelete = ["ledger_entries", "payments", "pix_charges"];

const CHECK = "23514";
const UNIQUE = "23505";
const FOREIGN_KEY = "23503";

const TXID = "CPTEST0000000000000000000001";
const TXID_2 = "CPTEST0000000000000000000002";
const E2E = "E00416968202612071415TEST0000001";

/**
 * Runs the statements, then checks the deferred constraints as COMMIT would
 * (SET CONSTRAINTS ALL IMMEDIATE), and always rolls them back. The PostgreSQL
 * error code, or null when the transaction could commit.
 */
async function atCommit(
  client: pg.PoolClient,
  ...statements: [string, unknown[]?][]
): Promise<string | null> {
  await client.query("SAVEPOINT commit_probe");
  try {
    for (const [sql, params] of statements) await client.query(sql, params ?? []);
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  } finally {
    await client.query("ROLLBACK TO SAVEPOINT commit_probe");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
  }
}

/**
 * A city, two installers, a client and an order of R$ 980 whose job is
 * finished and waits for its Pix, with the first installer on it.
 */
async function fixture(client: pg.PoolClient) {
  const one = async (sql: string, params: unknown[] = []) =>
    (await client.query(sql, params)).rows[0].id as string;
  const city = await one(
    "insert into cities (code, slug, name) values ('TST', 'test-city', 'Test') returning id",
  );
  const installer = await one(
    "insert into users (name, email, role) values ('Mestre Teste', 'mestre@test.example', 'installer') returning id",
  );
  const other = await one(
    "insert into users (name, email, role) values ('Outro Mestre', 'outro@test.example', 'installer') returning id",
  );
  const owner = await one(
    "insert into users (name, email, role) values ('Dono Teste', 'dono@test.example', 'owner') returning id",
  );
  const customer = await one(
    "insert into clients (name, phone_e164, city_id) values ('Cliente Teste', '+5547900000001', $1) returning id",
    [city],
  );
  const order = await one(
    `insert into orders (client_id, city_id, title, status, final_amount_cents)
       values ($1, $2, 'Teste', 'awaiting_payment', 98000) returning id`,
    [customer, city],
  );
  const order2 = await one(
    `insert into orders (client_id, city_id, title, status, final_amount_cents)
       values ($1, $2, 'Teste 2', 'awaiting_payment', 50000) returning id`,
    [customer, city],
  );
  await client.query("insert into order_installers (order_id, user_id) values ($1, $2)", [order, installer]);
  // The fixture itself must be able to commit.
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  await client.query("SET CONSTRAINTS ALL DEFERRED");
  return { city, installer, other, owner, customer, order, order2 };
}

const insertCharge = `insert into pix_charges (order_id, txid, amount_cents, expires_at, status, paid_at)
  values ($1, $2, $3, now() + interval '1 day', $4, $5) returning id`;

const insertPix = `insert into payments (order_id, pix_charge_id, method, amount_cents, status, txid, e2e_id, paid_at)
  values ($1, $2, 'pix', $3, $4, $5, $6, now()) returning id`;

describe("migrations (B-05a)", () => {
  it("created the money tables", async () => {
    const { rows } = await pool.query(
      "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
    );
    expect(rows.map((row) => row.table_name)).toEqual(expect.arrayContaining(part3a));
  });

  it("lets the app role read and write them, but not delete payments, charges or ledger entries", async () => {
    for (const table of part3a) {
      const { rows } = await pool.query(
        `select has_table_privilege('casaprumo_app', $1, 'SELECT, INSERT, UPDATE') as rw,
                has_table_privilege('casaprumo_app', $1, 'DELETE') as del`,
        [table],
      );
      expect({ table, ...rows[0] }).toEqual({ table, rw: true, del: !noDelete.includes(table) });
    }
  });

  it("is in the migration journal", () => {
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
      entries: { tag: string }[];
    };
    expect(journal.entries.map((e) => e.tag)).toEqual(
      expect.arrayContaining(["0005_core_schema_part_3a_money", "0006_order_payment_state"]),
    );
  });
});

describe("Pix charges (invariant 3)", () => {
  it("takes a txid of 26 to 35 letters and digits, once", () =>
    rolledBack(pool, async (client) => {
      const { order, order2 } = await fixture(client);
      const charge = (o: string, txid: string) =>
        errorCodeOf(client, insertCharge, [o, txid, 98000, "active", null]);
      expect(await charge(order, "SHORT123")).toBe(CHECK);
      expect(await charge(order, "CPTEST-0000000000000000000001")).toBe(CHECK);
      expect(await charge(order, "A".repeat(36))).toBe(CHECK);
      expect(await charge(order, TXID)).toBeNull();
      expect(await charge(order2, TXID)).toBe(UNIQUE);
    }));

  it("keeps one active charge per order; a new one after the old one is closed", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      await client.query(insertCharge, [order, TXID, 98000, "active", null]);
      expect(await errorCodeOf(client, insertCharge, [order, TXID_2, 98000, "active", null])).toBe(UNIQUE);
      await client.query("update pix_charges set status = 'expired' where txid = $1", [TXID]);
      expect(await errorCodeOf(client, insertCharge, [order, TXID_2, 98000, "active", null])).toBeNull();
    }));

  it("refuses a zero amount, a paid charge without its time and an expiry before creation", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      expect(await errorCodeOf(client, insertCharge, [order, TXID, 0, "active", null])).toBe(CHECK);
      expect(await errorCodeOf(client, insertCharge, [order, TXID, 98000, "paid", null])).toBe(CHECK);
      expect(
        await errorCodeOf(client, insertCharge, [order, TXID, 98000, "active", "2026-12-07T14:00:00Z"]),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(
          client,
          "insert into pix_charges (order_id, txid, amount_cents, expires_at) values ($1, $2, 98000, now() - interval '1 second')",
          [order, TXID],
        ),
      ).toBe(CHECK);
    }));
});

describe("payments (invariant 4)", () => {
  it("keeps one payment per Pix EndToEndId, in the bank format", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const pix = (e2e: string) => errorCodeOf(client, insertPix, [order, null, 98000, "pending", null, e2e]);
      expect(await pix("E123")).toBe(CHECK);
      expect(await pix("e00416968202612071415TEST0000001")).toBe(CHECK);
      expect(await pix(E2E)).toBeNull();
      // A replayed webhook cannot create a second payment.
      expect(await pix(E2E)).toBe(UNIQUE);
    }));

  it("gives every Pix an EndToEndId and only Pix a txid or EndToEndId", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const pay = (method: string, txid: string | null, e2e: string | null) =>
        errorCodeOf(
          client,
          "insert into payments (order_id, method, amount_cents, status, txid, e2e_id, paid_at) values ($1, $2, 1000, 'pending', $3, $4, now())",
          [order, method, txid, e2e],
        );
      expect(await pay("pix", TXID, null)).toBe(CHECK);
      expect(await pay("cash", null, E2E)).toBe(CHECK);
      expect(await pay("card", TXID, null)).toBe(CHECK);
      expect(await pay("pix", "bad txid!", E2E)).toBe(CHECK);
      expect(await pay("cash", null, null)).toBeNull();
    }));

  it("lets only a Pix arrive without an order (the unmatched inbox)", () =>
    rolledBack(pool, async (client) => {
      await fixture(client);
      const pay = (method: string, e2e: string | null) =>
        errorCodeOf(
          client,
          "insert into payments (method, amount_cents, e2e_id, paid_at) values ($1, 5000, $2, now())",
          [method, e2e],
        );
      expect(await pay("cash", null)).toBe(CHECK);
      expect(await pay("pix", E2E)).toBeNull();
    }));

  it("refuses a zero amount", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      expect(await errorCodeOf(client, insertPix, [order, null, 0, "pending", null, E2E])).toBe(CHECK);
    }));

  it("matches a charge only with the same order and txid", () =>
    rolledBack(pool, async (client) => {
      const { order, order2 } = await fixture(client);
      const charge = (await client.query(insertCharge, [order, TXID, 98000, "active", null])).rows[0].id;
      expect(await errorCodeOf(client, insertPix, [order2, charge, 98000, "pending", TXID, E2E])).toBe(
        FOREIGN_KEY,
      );
      expect(await errorCodeOf(client, insertPix, [order, charge, 98000, "pending", TXID_2, E2E])).toBe(
        FOREIGN_KEY,
      );
      expect(await errorCodeOf(client, insertPix, [order, charge, 98000, "pending", null, E2E])).toBe(CHECK);
      expect(await errorCodeOf(client, insertPix, [null, charge, 98000, "pending", TXID, E2E])).toBe(CHECK);
      expect(await errorCodeOf(client, insertPix, [order, charge, 98000, "pending", TXID, E2E])).toBeNull();
    }));
});

describe("order status agrees with its money at commit (invariant 2)", () => {
  it("is paid when the confirmed Pix covers the amount and the charge is closed", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const charge = (await client.query(insertCharge, [order, TXID, 98000, "active", null])).rows[0].id;
      const paid = "update orders set status = 'paid', paid_at = now() where id = $1";
      const closeCharge = "update pix_charges set status = 'paid', paid_at = now() where id = $1";
      const pix = (amount: number, status = "confirmed"): [string, unknown[]] => [
        insertPix,
        [order, charge, amount, status, TXID, E2E],
      ];

      // The webhook's three writes, in any order, commit together.
      expect(await atCommit(client, [paid, [order]], [closeCharge, [charge]], pix(98000))).toBeNull();
      expect(await atCommit(client, pix(98000), [paid, [order]], [closeCharge, [charge]])).toBeNull();
      // An overpayment is still paid.
      expect(await atCommit(client, pix(100000), [paid, [order]], [closeCharge, [charge]])).toBeNull();

      expect(await atCommit(client, [paid, [order]], [closeCharge, [charge]])).toBe(CHECK);
      expect(await atCommit(client, pix(50000), [paid, [order]], [closeCharge, [charge]])).toBe(CHECK);
      // A pending or reversed payment does not count.
      expect(await atCommit(client, pix(98000, "pending"), [paid, [order]], [closeCharge, [charge]])).toBe(
        CHECK,
      );
      expect(await atCommit(client, pix(98000, "reversed"), [paid, [order]], [closeCharge, [charge]])).toBe(
        CHECK,
      );
      // Paid, but the charge was left open.
      expect(await atCommit(client, pix(98000), [paid, [order]])).toBe(CHECK);
    }));

  it("is partially paid only between nothing and the full amount", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const partial = "update orders set status = 'partially_paid' where id = $1";
      const cash = (amount: number): [string, unknown[]] => [
        "insert into payments (order_id, method, amount_cents, paid_at) values ($1, 'cash', $2, now())",
        [order, amount],
      ];
      expect(await atCommit(client, cash(30000), [partial, [order]])).toBeNull();
      expect(await atCommit(client, [partial, [order]])).toBe(CHECK);
      expect(await atCommit(client, cash(98000), [partial, [order]])).toBe(CHECK);
      // Waiting for the Pix with money already in is partially paid, not waiting.
      expect(await atCommit(client, cash(30000))).toBe(CHECK);
    }));

  it("keeps an active charge only while the order waits for money", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const charge: [string, unknown[]] = [insertCharge, [order, TXID, 98000, "active", null]];
      expect(await atCommit(client, charge)).toBeNull();
      expect(
        await atCommit(client, charge, [
          "update orders set status = 'lost', lost_reason = 'no_reply' where id = $1",
          [order],
        ]),
      ).toBe(CHECK);
    }));

  it("works for the app's own database role, not only for the owner of the tables", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      await client.query("SET LOCAL ROLE casaprumo_app");
      // Row-level security (B-11): the app names who acts; "system" sees every row.
      await client.query("select set_config('casaprumo.scope_role', 'system', true)");
      const charge = (await client.query(insertCharge, [order, TXID, 98000, "active", null])).rows[0].id;
      expect(
        await atCommit(
          client,
          [insertPix, [order, charge, 98000, "confirmed", TXID, E2E]],
          ["update pix_charges set status = 'paid', paid_at = now() where id = $1", [charge]],
          ["update orders set status = 'paid', paid_at = now() where id = $1", [order]],
        ),
      ).toBeNull();
      expect(
        await atCommit(client, ["update orders set status = 'paid', paid_at = now() where id = $1", [order]]),
      ).toBe(CHECK);
      expect(await errorCodeOf(client, "delete from pix_charges where id = $1", [charge])).toBe("42501");
      await client.query("RESET ROLE");
    }));

  it("lets the owner mark it paid without the money, with a reason", () =>
    rolledBack(pool, async (client) => {
      const { order, owner } = await fixture(client);
      const set = (sql: string) => `update orders set ${sql} where id = $1`;
      expect(
        await atCommit(client, [
          set(
            `status = 'paid', paid_at = now(), paid_override_by = '${owner}', paid_override_reason = 'cash on site'`,
          ),
          [order],
        ]),
      ).toBeNull();
      expect(await errorCodeOf(client, set(`paid_override_by = '${owner}'`), [order])).toBe(CHECK);
      expect(
        await errorCodeOf(client, set(`paid_override_by = '${owner}', paid_override_reason = 'x'`), [order]),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(
          client,
          set(`status = 'paid', paid_at = now(), paid_override_by = '${owner}', paid_override_reason = '  '`),
          [order],
        ),
      ).toBe(CHECK);
    }));

  it("refuses to reverse the payment of a paid order without moving the order", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      await client.query(
        "insert into payments (order_id, method, amount_cents, paid_at) values ($1, 'cash', 98000, now())",
        [order],
      );
      await client.query("update orders set status = 'paid', paid_at = now() where id = $1", [order]);
      expect(await atCommit(client)).toBeNull();
      expect(
        await atCommit(client, ["update payments set status = 'reversed' where order_id = $1", [order]]),
      ).toBe(CHECK);
      expect(
        await atCommit(client, ["update payments set order_id = null where order_id = $1", [order]]),
      ).toBe(CHECK);
    }));
});

describe("unmatched Pix inbox", () => {
  it("holds a payment once, and a resolution with who and when", () =>
    rolledBack(pool, async (client) => {
      const { owner } = await fixture(client);
      const payment = (
        await client.query(
          "insert into payments (method, amount_cents, e2e_id, paid_at) values ('pix', 5000, $1, now()) returning id",
          [E2E],
        )
      ).rows[0].id;
      const insert =
        "insert into unmatched_payments (payment_id, reason, resolved_by, resolved_at) values ($1, $2, $3, $4)";
      expect(await errorCodeOf(client, insert, [payment, "no_txid", owner, null])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, [payment, "no_txid", null, null])).toBeNull();
      expect(await errorCodeOf(client, insert, [payment, "unknown_txid", null, null])).toBe(UNIQUE);
    }));
});

describe("ledger", () => {
  const insert = `insert into ledger_entries (type, category, amount_cents, date, description, payment_id, payout_id)
    values ($1, $2, $3, '2026-12-07', 'x', $4, $5)`;

  it("takes each category only with its type, and positive amounts", () =>
    rolledBack(pool, async (client) => {
      await fixture(client);
      expect(await errorCodeOf(client, insert, ["income", "fuel", 1000, null, null])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, ["investment", "ads", 1000, null, null])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, ["expense", "services", 1000, null, null])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, ["expense", "fuel", 0, null, null])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, ["expense", "fuel", -1000, null, null])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, ["investment", "tools", 65000, null, null])).toBeNull();
    }));

  it("books a payment as income once; a soft-deleted entry can be replaced", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const payment = (
        await client.query(
          "insert into payments (order_id, method, amount_cents, status, paid_at) values ($1, 'cash', 98000, 'pending', now()) returning id",
          [order],
        )
      ).rows[0].id;
      expect(await errorCodeOf(client, insert, ["expense", "other", 98000, payment, null])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, ["income", "services", 98000, payment, null])).toBeNull();
      expect(await errorCodeOf(client, insert, ["income", "services", 98000, payment, null])).toBe(UNIQUE);
      await client.query("update ledger_entries set deleted_at = now() where payment_id = $1", [payment]);
      expect(await errorCodeOf(client, insert, ["income", "services", 98000, payment, null])).toBeNull();
    }));

  it("books a payout only as a payouts expense", () =>
    rolledBack(pool, async (client) => {
      const { installer } = await fixture(client);
      const payout = (
        await client.query(
          "insert into payouts (user_id, period_start, period_end, due_on) values ($1, '2026-12-01', '2026-12-31', '2027-01-05') returning id",
          [installer],
        )
      ).rows[0].id;
      expect(await errorCodeOf(client, insert, ["expense", "other", 242000, null, payout])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, ["expense", "payouts", 242000, null, payout])).toBeNull();
      expect(await errorCodeOf(client, insert, ["expense", "payouts", 242000, null, payout])).toBe(UNIQUE);
    }));
});

describe("pay models, payouts and accruals", () => {
  it("checks the parameters of each pay model type", () =>
    rolledBack(pool, async (client) => {
      const { installer } = await fixture(client);
      const insert = "insert into pay_models (user_id, type, params, effective_from) values ($1, $2, $3, $4)";
      const model = (type: string, params: unknown, from = "2026-11-01") =>
        errorCodeOf(client, insert, [installer, type, JSON.stringify(params), from]);
      expect(await model("pct_of_job", { share_bp: 0 })).toBe(CHECK);
      expect(await model("pct_of_job", { share_bp: 10001 })).toBe(CHECK);
      expect(await model("pct_of_job", { share_bp: "4000" })).toBe(CHECK);
      expect(await model("pct_of_job", { share_bp: 40.5 })).toBe(CHECK);
      expect(await model("pct_of_job", [4000])).toBe(CHECK);
      expect(await model("pct_of_job", {})).toBe(CHECK);
      expect(await model("fixed", { monthly_cents: -1 })).toBe(CHECK);
      expect(await model("fixed_plus_bonus", { monthly_cents: 250000, bonus_per_order_cents: 3000 })).toBe(
        CHECK,
      );
      expect(
        await model("fixed_plus_bonus", {
          monthly_cents: 250000,
          bonus_per_order_cents: 3000,
          bonus_after_orders: 20,
        }),
      ).toBeNull();
      expect(await model("pct_of_job", { share_bp: 4000 }, "2026-12-01")).toBeNull();
      // One version per person and day.
      expect(await model("pct_of_job", { share_bp: 4500 }, "2026-12-01")).toBe(UNIQUE);
    }));

  it("keeps a payout's period in order, and paid only with its time and method", () =>
    rolledBack(pool, async (client) => {
      const { installer } = await fixture(client);
      const insert = `insert into payouts (user_id, period_start, period_end, due_on, amount_cents, status, paid_at, method)
        values ($1, $2, '2026-12-31', '2027-01-05', $3, $4, $5, $6)`;
      expect(await errorCodeOf(client, insert, [installer, "2027-01-01", 0, "due", null, null])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, [installer, "2026-12-01", -1, "due", null, null])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, [installer, "2026-12-01", 242000, "paid", null, "pix"])).toBe(
        CHECK,
      );
      expect(
        await errorCodeOf(client, insert, [
          installer,
          "2026-12-01",
          242000,
          "paid",
          "2027-01-05T15:00:00Z",
          null,
        ]),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(client, insert, [installer, "2026-12-01", 242000, "due", null, null]),
      ).toBeNull();
      expect(await errorCodeOf(client, insert, [installer, "2026-12-01", 242000, "due", null, null])).toBe(
        UNIQUE,
      );
    }));

  it("accrues once per order and installer, to that installer's payout", () =>
    rolledBack(pool, async (client) => {
      const { installer, other, order, order2 } = await fixture(client);
      const payout = async (user: string) =>
        (
          await client.query(
            "insert into payouts (user_id, period_start, period_end, due_on) values ($1, '2026-12-01', '2026-12-31', '2027-01-05') returning id",
            [user],
          )
        ).rows[0].id as string;
      const mine = await payout(installer);
      const theirs = await payout(other);
      const insert = `insert into payout_accruals (payout_id, order_id, user_id, base_cents, rate_bp, amount_cents)
        values ($1, $2, $3, 98000, 4000, 39200)`;
      // Someone else's payout, or an installer who is not on the order.
      expect(await errorCodeOf(client, insert, [theirs, order, installer])).toBe(FOREIGN_KEY);
      expect(await errorCodeOf(client, insert, [mine, order2, installer])).toBe(FOREIGN_KEY);
      expect(await errorCodeOf(client, insert, [mine, order, installer])).toBeNull();
      // A replayed webhook cannot accrue twice.
      expect(await errorCodeOf(client, insert, [mine, order, installer])).toBe(UNIQUE);
    }));
});

describe("partner commissions", () => {
  it("keeps one live commission per order and a rate between 0 and 100%", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const partner = (
        await client.query(
          "insert into partners (name, type, commission_bp) values ('Studio Teste', 'designer', 1000) returning id",
        )
      ).rows[0].id;
      const insert =
        "insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, status) values ($1, $2, 98000, $3, 9800, $4)";
      expect(await errorCodeOf(client, insert, [partner, order, 10001, "accrued"])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, [partner, order, 1000, "paid"])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, [partner, order, 1000, "accrued"])).toBeNull();
      expect(await errorCodeOf(client, insert, [partner, order, 1000, "accrued"])).toBe(UNIQUE);
      await client.query("update partner_commissions set status = 'cancelled' where order_id = $1", [order]);
      expect(await errorCodeOf(client, insert, [partner, order, 1000, "accrued"])).toBeNull();
    }));
});

describe("demo seed: money (npm run db:seed)", () => {
  it("pays every paid order by Pix, leaves #0148 waiting with one active charge, and can commit", () =>
    rolledBack(pool, async (client) => {
      const db = drizzle({ client, schema });
      const counts = await seedDemo(db);
      expect(counts).toMatchObject({ pixCharges: 9, payments: 8, payModels: 1, payouts: 1 });

      const unpaid = await client.query(
        `select o.number from orders o
          where o.status = 'paid'
            and o.final_amount_cents > (select coalesce(sum(amount_cents), 0) from payments p
                                         where p.order_id = o.id and p.status = 'confirmed')`,
      );
      expect(unpaid.rows).toEqual([]);

      const waiting = await client.query(
        `select o.number, o.status::text from pix_charges c join orders o on o.id = c.order_id where c.status = 'active'`,
      );
      expect(waiting.rows).toEqual([{ number: 148, status: "awaiting_payment" }]);

      // Every seeded payment is booked as income once (Finance agrees with the payments).
      const booked = await client.query(
        `select count(*)::int as n from payments p join ledger_entries l on l.payment_id = p.id and l.amount_cents = p.amount_cents`,
      );
      expect(booked.rows[0].n).toBe(8);

      // December payout of the installer: R$ 2.420, due on 05/01 (installer app).
      const payout = await client.query("select amount_cents::int as amount, due_on::text from payouts");
      expect(payout.rows).toEqual([{ amount: 242_000, due_on: "2027-01-05" }]);

      // The deferred checks pass: the seed would commit.
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    }));
});
