import { drizzle } from "drizzle-orm/node-postgres";
import { sql, TransactionRollbackError } from "drizzle-orm";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { pricingSettings } from "@/demo/pricing";
import { computeMargin } from "@/lib/margin-engine";
import { rowScopeOf, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit";
import { loadOrderMarginContext, MARGIN_RULES_KEY, MarginError, orderMargin } from "@/server/margin";
import { TRAVEL_KEY } from "@/server/quotes";
import { dbRepositories } from "@/server/repositories/db";
import { databaseUrl, rolledBack } from "../db/helpers";

// B-19 on a real PostgreSQL: what an order's margin is made of (pay models in
// force, stock used, travel cost, `margin.rules`), the margin from the order's
// amount, and the owner-only rule on the quote page's data.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

const AT = new Date("2026-12-15T15:00:00Z");

/** A city with a travel cost, an order of R$ 1.000 with two installers, a job and a quote. */
async function fixture(client: pg.PoolClient) {
  const one = async (text: string, params: unknown[] = []) =>
    (await client.query(text, params)).rows[0].id as string;
  const user = (name: string, role: string) =>
    one("insert into users (name, email, role) values ($1, $2, $3) returning id", [
      name,
      `${name.toLowerCase().replace(/\W/g, "")}@test.example`,
      role,
    ]);
  const ana = await user("Ana Teste", "installer");
  const bruno = await user("Bruno Teste", "installer");
  const city = await one(
    "insert into cities (code, slug, name) values ('TST', 'test-city', 'Test') returning id",
  );
  const clientId = await one(
    "insert into clients (name, phone_e164, city_id) values ('Cliente', '+5547900000001', $1) returning id",
    [city],
  );
  const order = await one(
    "insert into orders (client_id, city_id, title, final_amount_cents) values ($1, $2, 'Teste', 100000) returning id",
    [clientId, city],
  );
  await client.query(
    "insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 6000), ($1, $3, 4000)",
    [order, ana, bruno],
  );
  // Ana: 40% until the 10th, then 45%; a model from next month is not in force yet.
  await client.query(
    `insert into pay_models (user_id, type, params, effective_from) values
       ($1, 'pct_of_job', '{"share_bp": 4000}', '2026-11-01'),
       ($1, 'pct_of_job', '{"share_bp": 4500}', '2026-12-10'),
       ($1, 'pct_of_job', '{"share_bp": 9000}', '2027-01-01'),
       ($2, 'fixed_plus_bonus', '{"monthly_cents": 250000, "bonus_per_order_cents": 3000, "bonus_after_orders": 20}', '2026-11-01')`,
    [ana, bruno],
  );
  const job = await one("insert into jobs (order_id, installer_id) values ($1, $2) returning id", [
    order,
    ana,
  ]);
  await client.query("insert into settings (key, value, effective_from) values ($1, $2, '2026-01-01')", [
    TRAVEL_KEY,
    JSON.stringify({ "test-city": { feeCents: 5_000, costCents: 3_500 } }),
  ]);
  const step = await one(
    "insert into price_steps (code, name, multiplier_bp, active_from) values ('base', 'Base', 10000, '2026-01-01') returning id",
  );
  const service = await one(
    `insert into services (code, name_ru, name_pt, base_price_cents, b2b_price_cents, consumables_est_cents)
     values ('tv-test', 'tv', 'tv', 47500, 40000, 1500) returning id`,
  );
  const quote = await one(
    `insert into quotes (order_id, price_step_id, subtotal_cents, travel_fee_cents, total_cents)
     values ($1, $2, 95000, 5000, 100000) returning id`,
    [order, step],
  );
  await client.query(
    "insert into quote_items (quote_id, position, service_id, qty, unit_price_cents) values ($1, 1, $2, 2, 47500)",
    [quote, service],
  );
  return { ana, bruno, order, job };
}

async function item(client: pg.PoolClient, code: string, costCents: number): Promise<string> {
  return (
    await client.query(
      `insert into inventory_items (code, name_ru, name_pt, unit_ru, unit_pt, cost_cents)
       values ($1, $1, $1, 'шт', 'un', $2) returning id`,
      [code, costCents],
    )
  ).rows[0].id;
}

describe("margin engine on the server (B-19)", () => {
  it("reads the pay model in force on the day, the travel cost and the default rules", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const tx = drizzle({ client, schema });
      const context = await loadOrderMarginContext(tx, f.order, AT);
      expect(context).toEqual({
        installers: [
          { orderShareBp: expect.any(Number), terms: expect.anything() },
          { orderShareBp: expect.any(Number), terms: expect.anything() },
        ],
        consumablesActualCents: null,
        travelCostCents: 3_500,
        // No `travel.fuel` yet (B-49): the city's tariff, marked as such.
        travelSource: "city_tariff",
        fuel: { kind: "none", reason: "no_settings" },
        adCostCents: null,
        rules: { defaultInstallerShareBp: pricingSettings.installerShareBp, taxBp: pricingSettings.taxBp },
      });
      const byShare = Object.fromEntries(context!.installers.map((i) => [i.orderShareBp, i.terms]));
      expect(byShare[6_000]).toEqual({ type: "pct_of_job", shareBp: 4_500 });
      expect(byShare[4_000]).toEqual({ type: "fixed_plus_bonus", bonusPerOrderCents: 3_000 });
      // Before the 10th, Ana's older model is the one in force.
      const earlier = await loadOrderMarginContext(tx, f.order, new Date("2026-12-05T15:00:00Z"));
      expect(earlier!.installers.find((i) => i.orderShareBp === 6_000)?.terms).toEqual({
        type: "pct_of_job",
        shareBp: 4_000,
      });
      expect(await loadOrderMarginContext(tx, "00000000-0000-7000-8000-000000000000", AT)).toBeNull();
    }));

  it("computes the margin from the order's amount, with the services' estimate", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const tx = drizzle({ client, schema });
      const result = await orderMargin(tx, f.order, AT);
      expect(result?.revenueSource).toBe("final_amount");
      const expected = computeMargin({
        revenueCents: 100_000,
        installers: [
          { orderShareBp: 6_000, terms: { type: "pct_of_job", shareBp: 4_500 } },
          { orderShareBp: 4_000, terms: { type: "fixed_plus_bonus", bonusPerOrderCents: 3_000 } },
        ],
        consumables: { source: "estimate", cents: 3_000 },
        travelCostCents: 3_500,
        adCostCents: null,
        rules: { defaultInstallerShareBp: 4_000, taxBp: 150 },
      });
      expect(result?.breakdown).toEqual(expected);
      // 1000 − 270 − 12 − 30 − 35 − 15
      expect(expected.marginCents).toBe(100_000 - 27_000 - 1_200 - 3_000 - 3_500 - 1_500);
    }));

  it("uses the stock the jobs took, net of returns, at the item's cost", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const anchors = await item(client, "anchor-test", 250);
      const cable = await item(client, "cable-test", 1_000);
      await client.query(
        `insert into stock_movements (item_id, qty, reason, job_id) values
           ($1, 10, 'purchase', null), ($1, -6, 'job_use', $3), ($1, 2, 'return', $3),
           ($2, -1, 'job_use', $3)`,
        [anchors, cable, f.job],
      );
      const tx = drizzle({ client, schema });
      const context = await loadOrderMarginContext(tx, f.order, AT);
      // 4 anchors × R$ 2,50 + 1 cable × R$ 10
      expect(context?.consumablesActualCents).toBe(2_000);
      const result = await orderMargin(tx, f.order, AT);
      expect(result?.breakdown.consumablesCents).toBe(2_000);
      expect(result?.breakdown.sources.consumables).toBe("actual");
    }));

  it("takes the quote's total while the order has no amount, and nothing without either", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      await client.query("update orders set final_amount_cents = null where id = $1", [f.order]);
      const tx = drizzle({ client, schema });
      const result = await orderMargin(tx, f.order, AT);
      expect(result?.revenueSource).toBe("quote");
      expect(result?.breakdown.revenueCents).toBe(100_000);
      await client.query("update quotes set deleted_at = now() where order_id = $1", [f.order]);
      expect(await orderMargin(tx, f.order, AT)).toBeNull();
    }));

  it("marks a city with no travel setting instead of counting a free road", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const other = (
        await client.query(
          "insert into cities (code, slug, name) values ('OTR', 'other-city', 'Other') returning id",
        )
      ).rows[0].id as string;
      await client.query("update orders set city_id = $1 where id = $2", [other, f.order]);
      const tx = drizzle({ client, schema });
      const context = await loadOrderMarginContext(tx, f.order, AT);
      // B-19b: unknown, not R$ 0; the margin says it leaves the road out.
      expect(context?.travelCostCents).toBeNull();
      const result = await orderMargin(tx, f.order, AT);
      expect(result?.breakdown.travelCostCents).toBe(0);
      expect(result?.breakdown.sources.travel).toBe("missing");
    }));

  it("refuses a margin read under any scope but the owner's or the server's", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const tx = drizzle({ client, schema });
      const as = (role: string) =>
        client.query("select set_config('casaprumo.scope_role', $1, true)", [role]);
      for (const role of ["manager", "installer", "accountant", "contractor"]) {
        await as(role);
        for (const read of [loadOrderMarginContext, orderMargin]) {
          const error = await read(tx, f.order, AT).catch((e: unknown) => e);
          expect(error).toBeInstanceOf(MarginError);
          expect((error as MarginError).code).toBe("NOT_ALLOWED");
        }
      }
      for (const role of ["owner", "system"]) {
        await as(role);
        expect(await orderMargin(tx, f.order, AT)).not.toBeNull();
      }
    }));

  it("reads margin.rules in force and refuses one that does not parse", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      await client.query(
        "insert into settings (key, value, version, effective_from) values ($1, $2, 1, '2026-12-01'), ($1, $3, 2, '2027-01-01')",
        [
          MARGIN_RULES_KEY,
          JSON.stringify({ defaultInstallerShareBp: 3_500, taxBp: 600 }),
          JSON.stringify({ taxBp: 900 }),
        ],
      );
      const tx = drizzle({ client, schema });
      const context = await loadOrderMarginContext(tx, f.order, AT);
      expect(context?.rules).toEqual({ defaultInstallerShareBp: 3_500, taxBp: 600 });
      const error = await loadOrderMarginContext(tx, f.order, new Date("2027-01-02T12:00:00Z")).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(MarginError);
      expect((error as MarginError).code).toBe("SETTINGS_INVALID");
    }));
});

/** Runs `fn` on a freshly seeded database inside a transaction that is always rolled back. */
async function seeded(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await seedDemo(tx);
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

describe("quote page data (B-19, owner only)", () => {
  it("carries the margin context for the owner and nothing for the manager", () =>
    seeded(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`select id from users where role = 'owner' and status = 'active' limit 1`,
      );
      const owner = rows[0]!;
      const [manager] = await tx
        .insert(schema.users)
        .values({ name: "Gerente Teste", email: "gerente@test.example", role: "manager" })
        .returning({ id: schema.users.id });
      const ownerRepos = dbRepositories(tx, rowScopeOf({ role: "owner", personId: owner.id }));
      const asOwner = await ownerRepos.quotes.load("0151", { margin: true });
      expect(asOwner?.margin).toMatchObject({
        adCostCents: null,
        rules: { defaultInstallerShareBp: expect.any(Number), taxBp: expect.any(Number) },
      });
      const asManager = await dbRepositories(
        tx,
        rowScopeOf({ role: "manager", personId: manager.id }),
      ).quotes.load("0151", { margin: true });
      expect(asManager?.client.firstName).toBe("Patrícia");
      expect(asManager?.margin).toBeNull();
      // Background work reads as the company, not as the owner: no margin on a page either.
      expect(
        (await dbRepositories(tx, systemScope).quotes.load("0151", { margin: true }))?.margin,
      ).toBeNull();
      // A page that does not ask for it (the client PDF preview) gets none, the owner's included.
      expect((await ownerRepos.quotes.load("0151"))?.margin).toBeNull();
    }));

  it("still opens the quote when margin.rules does not parse, and says the margin is unavailable", () =>
    seeded(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`select id from users where role = 'owner' and status = 'active' limit 1`,
      );
      await tx.execute(
        sql`insert into settings (key, value, version, effective_from) values (${MARGIN_RULES_KEY}, '{"taxBp": -1}', 900, '2020-01-01')`,
      );
      const ownerRepos = dbRepositories(tx, rowScopeOf({ role: "owner", personId: rows[0]!.id }));
      const page = await ownerRepos.quotes.load("0151", { margin: true });
      expect(page?.client.firstName).toBe("Patrícia");
      expect(page?.margin).toBeNull();
      expect(page?.marginUnavailable).toBe(true);
    }));
});
