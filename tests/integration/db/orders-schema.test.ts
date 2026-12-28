import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { orderStatuses } from "@/demo/types";
import { databaseUrl, errorCodeOf, rolledBack } from "./helpers";

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
afterAll(() => pool.end());

const part2 = [
  "clients",
  "jobs",
  "leads",
  "order_installers",
  "orders",
  "partners",
  "price_steps",
  "quote_items",
  "quotes",
  "services",
];

const CHECK = "23514";
const UNIQUE = "23505";
const FOREIGN_KEY = "23503";

/** A city, an installer, a client and an order, inside the test's transaction. */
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
  const customer = await one(
    "insert into clients (name, phone_e164, city_id) values ('Cliente Teste', '+5547900000001', $1) returning id",
    [city],
  );
  const order = await one(
    "insert into orders (client_id, city_id, title) values ($1, $2, 'Teste') returning id",
    [customer, city],
  );
  const step = await one(
    "insert into price_steps (code, name, multiplier_bp, active_from) values ('base', 'Base', 10000, now()) returning id",
  );
  return { city, installer, other, customer, order, step };
}

describe("migrations (B-04)", () => {
  it("created the tables of part 2", async () => {
    const { rows } = await pool.query(
      "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
    );
    expect(rows.map((row) => row.table_name)).toEqual(expect.arrayContaining(part2));
  });

  it("gives the app role read and write on every new table, and the order number sequence", async () => {
    for (const table of part2) {
      const { rows } = await pool.query(
        "select has_table_privilege('casaprumo_app', $1, 'SELECT, INSERT, UPDATE, DELETE') as ok",
        [table],
      );
      expect({ table, ok: rows[0].ok }).toEqual({ table, ok: true });
    }
    const { rows } = await pool.query(
      "select has_sequence_privilege('casaprumo_app', pg_get_serial_sequence('orders', 'number'), 'USAGE') as ok",
    );
    expect(rows[0].ok).toBe(true);
  });

  it("is in the migration journal", () => {
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
      entries: { tag: string }[];
    };
    expect(journal.entries.map((e) => e.tag)).toEqual(
      expect.arrayContaining(["0003_core_schema_part_2", "0004_order_installer_shares"]),
    );
  });
});

describe("clients and leads", () => {
  it("keeps one client per phone and refuses a malformed one", () =>
    rolledBack(pool, async (client) => {
      const { city } = await fixture(client);
      const insert = "insert into clients (name, phone_e164, city_id) values ('X', $1, $2)";
      expect(await errorCodeOf(client, insert, ["+5547900000001", city])).toBe(UNIQUE);
      expect(await errorCodeOf(client, insert, ["47 9999-0000", city])).toBe(CHECK);
    }));

  it("records when and how marketing consent was given (invariant 5)", () =>
    rolledBack(pool, async (client) => {
      const { city } = await fixture(client);
      expect(
        await errorCodeOf(
          client,
          "insert into clients (name, phone_e164, city_id, marketing_consent) values ('X', '+5547900000002', $1, true)",
          [city],
        ),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(
          client,
          "insert into clients (name, phone_e164, city_id, consent_at, consent_source) values ('X', '+5547900000003', $1, now(), 'whatsapp')",
          [city],
        ),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(
          client,
          "insert into clients (name, phone_e164, city_id, marketing_consent, consent_at, consent_source) values ('X', '+5547900000004', $1, true, now(), 'whatsapp')",
          [city],
        ),
      ).toBeNull();
    }));

  it("takes a source detail only for AI assistants and upper-case campaign codes", () =>
    rolledBack(pool, async (client) => {
      const { city, customer } = await fixture(client);
      expect(
        await errorCodeOf(
          client,
          "insert into clients (name, phone_e164, city_id, source, source_detail) values ('X', '+5547900000005', $1, 'site', 'chatgpt')",
          [city],
        ),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(
          client,
          "insert into leads (client_id, source, campaign_code) values ($1, 'ig_ads', 'ig03')",
          [customer],
        ),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(
          client,
          "insert into leads (client_id, source, campaign_code) values ($1, 'ig_ads', 'IG03')",
          [customer],
        ),
      ).toBeNull();
    }));

  it("refuses to delete a client who has an order (soft delete only)", () =>
    rolledBack(pool, async (client) => {
      const { customer } = await fixture(client);
      expect(await errorCodeOf(client, "delete from clients where id = $1", [customer])).toBe(FOREIGN_KEY);
    }));
});

describe("partners, services and price steps", () => {
  it("keeps a partner commission between 0 and 100%", () =>
    rolledBack(pool, async (client) => {
      const insert = "insert into partners (name, type, commission_bp) values ('P', 'designer', $1)";
      expect(await errorCodeOf(client, insert, [10001])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, [-1])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, [1000])).toBeNull();
    }));

  it("refuses negative prices and a repeated service code", () =>
    rolledBack(pool, async (client) => {
      const insert =
        "insert into services (code, name_ru, name_pt, base_price_cents, b2b_price_cents) values ($1, 'x', 'x', $2, 0)";
      expect(await errorCodeOf(client, insert, ["tv", -100])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, ["tv", 38000])).toBeNull();
      expect(await errorCodeOf(client, insert, ["tv", 38000])).toBe(UNIQUE);
      expect(await errorCodeOf(client, insert, ["TV Mount", 38000])).toBe(CHECK);
    }));

  it("refuses a price step that ends before it starts", () =>
    rolledBack(pool, async (client) => {
      expect(
        await errorCodeOf(
          client,
          "insert into price_steps (code, name, multiplier_bp, active_from, active_to) values ('plus20', '+20%', 12000, now(), now() - interval '1 day')",
        ),
      ).toBe(CHECK);
    }));
});

describe("quotes", () => {
  const insert = `insert into quotes (order_id, price_step_id, subtotal_cents, modifiers_cents, travel_fee_cents, total_cents,
    sent_at, valid_until, response, responded_at, refusal_reason) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`;
  const sent = "2026-12-06T13:00:00Z";
  const valid = "2026-12-13T13:00:00Z";

  it("keeps total = subtotal + modifiers + minimum top-up + travel fee, in centavos", () =>
    rolledBack(pool, async (client) => {
      const { order, step } = await fixture(client);
      const row = (total: number) => [
        order,
        step,
        100_000,
        15_000,
        3_000,
        total,
        null,
        null,
        null,
        null,
        null,
      ];
      expect(await errorCodeOf(client, insert, row(117_999))).toBe(CHECK);
      expect(await errorCodeOf(client, insert, row(118_000))).toBeNull();
      const topUp = (cents: number) =>
        errorCodeOf(
          client,
          "insert into quotes (order_id, price_step_id, subtotal_cents, minimum_top_up_cents, total_cents) values ($1, $2, 18000, $3, 25000)",
          [order, step, cents],
        );
      expect(await topUp(7_000)).toBeNull();
      expect(await topUp(6_999)).toBe(CHECK);
      expect(await topUp(-7_000)).toBe(CHECK);
    }));

  it("needs a sent quote for an answer, and a reason exactly when refused", () =>
    rolledBack(pool, async (client) => {
      const { order, step } = await fixture(client);
      const base = [order, step, 100_000, 0, 0, 100_000];
      const at = "2026-12-07T13:00:00Z";
      // An answer to a draft.
      expect(await errorCodeOf(client, insert, [...base, null, null, "accepted", at, null])).toBe(CHECK);
      // A validity without a send.
      expect(await errorCodeOf(client, insert, [...base, null, valid, null, null, null])).toBe(CHECK);
      // Refused without a reason, accepted with one.
      expect(await errorCodeOf(client, insert, [...base, sent, valid, "refused", at, null])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, [...base, sent, valid, "accepted", at, "too_expensive"])).toBe(
        CHECK,
      );
      expect(
        await errorCodeOf(client, insert, [...base, sent, valid, "refused", at, "too_expensive"]),
      ).toBeNull();
    }));

  it("refuses an item with no quantity and removes items with their quote", () =>
    rolledBack(pool, async (client) => {
      const { order, step } = await fixture(client);
      const quote = (
        await client.query(
          "insert into quotes (order_id, price_step_id, subtotal_cents, total_cents) values ($1, $2, 0, 0) returning id",
          [order, step],
        )
      ).rows[0].id;
      const service = (
        await client.query(
          "insert into services (code, name_ru, name_pt, base_price_cents, b2b_price_cents) values ('tv', 'ТВ', 'TV', 38000, 32000) returning id",
        )
      ).rows[0].id;
      const item =
        "insert into quote_items (quote_id, position, service_id, qty, unit_price_cents) values ($1, $2, $3, $4, 38000)";
      expect(await errorCodeOf(client, item, [quote, 0, service, 0])).toBe(CHECK);
      expect(await errorCodeOf(client, item, [quote, 0, service, 1])).toBeNull();
      expect(await errorCodeOf(client, item, [quote, 0, service, 1])).toBe(UNIQUE);
      await client.query("delete from quotes where id = $1", [quote]);
      const { rows } = await client.query("select count(*)::int as n from quote_items where quote_id = $1", [
        quote,
      ]);
      expect(rows[0].n).toBe(0);
    }));
});

describe("orders", () => {
  it("numbers orders from a sequence and keeps numbers unique", () =>
    rolledBack(pool, async (client) => {
      const { customer, city } = await fixture(client);
      const { rows } = await client.query("select number from orders where client_id = $1", [customer]);
      expect(rows[0].number).toBeGreaterThan(0);
      expect(
        await errorCodeOf(
          client,
          "insert into orders (number, client_id, city_id, title) values ($1, $2, $3, 'X')",
          [rows[0].number, customer, city],
        ),
      ).toBe(UNIQUE);
    }));

  it("is paid only with a paid time and an amount, and lost only with a reason", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const set = (sql: string) => errorCodeOf(client, `update orders set ${sql} where id = $1`, [order]);
      expect(await set("status = 'paid', final_amount_cents = 98000")).toBe(CHECK);
      expect(await set("status = 'paid', paid_at = now()")).toBe(CHECK);
      expect(await set("status = 'awaiting_payment'")).toBe(CHECK);
      expect(await set("final_amount_cents = -1")).toBe(CHECK);
      expect(await set("status = 'lost'")).toBe(CHECK);
      expect(await set("lost_reason = 'no_reply'")).toBe(CHECK);
      expect(await set("status = 'lost', lost_reason = 'no_reply'")).toBeNull();
      expect(
        await set("status = 'paid', lost_reason = null, final_amount_cents = 98000, paid_at = now()"),
      ).toBeNull();
    }));

  it("has every board column as a status", async () => {
    const { rows } = await pool.query("select unnest(enum_range(null::order_status))::text as s");
    expect(rows.map((r) => r.s)).toEqual(expect.arrayContaining([...orderStatuses]));
  });
});

describe("order installers and jobs", () => {
  it("keeps the installers' shares of one order at or under 100%", () =>
    rolledBack(pool, async (client) => {
      const { order, installer, other } = await fixture(client);
      await client.query("set constraints order_installers_shares_max immediate");
      const insert = "insert into order_installers (order_id, user_id, share_bp) values ($1, $2, $3)";
      expect(await errorCodeOf(client, insert, [order, installer, 6000])).toBeNull();
      expect(await errorCodeOf(client, insert, [order, other, 5000])).toBe(CHECK);
      expect(await errorCodeOf(client, insert, [order, other, 4000])).toBeNull();
      expect(
        await errorCodeOf(client, "update order_installers set share_bp = 7000 where user_id = $1", [
          installer,
        ]),
      ).toBe(CHECK);
    }));

  it("checks the shares at commit, so a service can move them in one transaction", () =>
    rolledBack(pool, async (client) => {
      const { order, installer, other } = await fixture(client);
      await client.query(
        "insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 10000)",
        [order, installer],
      );
      // Over 100% for a moment: allowed until the end of the transaction.
      await client.query("insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 5000)", [
        order,
        other,
      ]);
      await client.query("update order_installers set share_bp = 5000 where user_id = $1", [installer]);
      expect(await errorCodeOf(client, "set constraints order_installers_shares_max immediate")).toBeNull();
    }));

  it("takes a job only for an installer on the order", () =>
    rolledBack(pool, async (client) => {
      const { order, installer, other } = await fixture(client);
      await client.query("insert into order_installers (order_id, user_id) values ($1, $2)", [
        order,
        installer,
      ]);
      const insert = "insert into jobs (order_id, installer_id) values ($1, $2)";
      expect(await errorCodeOf(client, insert, [order, other])).toBe(FOREIGN_KEY);
      expect(await errorCodeOf(client, insert, [order, installer])).toBeNull();
      // And the installer cannot leave the order while the job is there.
      expect(
        await errorCodeOf(client, "delete from order_installers where order_id = $1 and user_id = $2", [
          order,
          installer,
        ]),
      ).toBe(FOREIGN_KEY);
    }));

  it("refuses a finish before the start or without one, and a malformed position", () =>
    rolledBack(pool, async (client) => {
      const { order, installer } = await fixture(client);
      await client.query("insert into order_installers (order_id, user_id) values ($1, $2)", [
        order,
        installer,
      ]);
      const insert =
        "insert into jobs (order_id, installer_id, started_at, finished_at, start_geo) values ($1, $2, $3, $4, $5)";
      const start = "2026-12-07T12:02:00Z";
      expect(await errorCodeOf(client, insert, [order, installer, start, "2026-12-07T12:00:00Z", null])).toBe(
        CHECK,
      );
      expect(await errorCodeOf(client, insert, [order, installer, null, start, null])).toBe(CHECK);
      expect(
        await errorCodeOf(client, insert, [order, installer, start, null, '{"lat": "x", "lng": 1}']),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(client, insert, [order, installer, start, null, '{"lat": 95, "lng": 1}']),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(client, insert, [
          order,
          installer,
          start,
          "2026-12-07T14:12:00Z",
          '{"lat": -26.99, "lng": -48.63}',
        ]),
      ).toBeNull();
    }));
});

describe("demo seed (npm run db:seed)", () => {
  // rolledBack() empties the tables first, so this runs on a seeded dev database too.
  it("loads the Phase A demo set, consistent with the screens", () =>
    rolledBack(pool, async (client) => {
      const db = drizzle({ client, schema });
      const counts = await seedDemo(db);
      expect(counts).toMatchObject({
        cities: 5,
        users: 5,
        partners: 5,
        campaigns: 5,
        adSpendDays: 35,
        services: 10,
        priceSteps: 5,
        jobs: 13,
      });
      expect(counts.orders).toBe(28);

      // Orders board: 3 · 2 · 1 · 2 · 7 · 2 on the 17 board orders.
      const board = await client.query(
        `select status::text, count(*)::int as n from orders
          where number in (150, 151, 152, 142, 143, 144, 145, 146, 131, 125, 126, 127, 128, 129, 130, 138, 139)
          group by status`,
      );
      expect(Object.fromEntries(board.rows.map((r) => [r.status, r.n]))).toEqual({
        new_lead: 3,
        quote_sent: 2,
        visit_scheduled: 1,
        job_scheduled: 2,
        paid: 7,
        lost: 2,
      });

      // Sprint KPI: the 7 paid board orders average R$ 812.
      const ticket = await client.query(
        "select avg(final_amount_cents)::int as avg from orders where status = 'paid' and number between 125 and 131",
      );
      expect(ticket.rows[0].avg).toBe(81_200);

      // The next order continues the numbering.
      const next = await client.query("select nextval(pg_get_serial_sequence('orders', 'number'))::int as n");
      expect(next.rows[0].n).toBe(153);

      // Price test: 14 sent quotes split 5 Base · 6 +20% · 3 +40%; #0151 has its draft with items.
      const steps = await client.query(
        `select s.code::text, count(*)::int as n from quotes q join price_steps s on s.id = q.price_step_id
          where q.sent_at is not null group by s.code`,
      );
      expect(Object.fromEntries(steps.rows.map((r) => [r.code, r.n]))).toEqual({
        base: 5,
        plus20: 6,
        plus40: 3,
      });
      const draft = await client.query(
        `select q.total_cents::int as total, sum(i.qty * i.unit_price_cents)::int as items
           from quotes q join orders o on o.id = q.order_id join quote_items i on i.quote_id = q.id
          where o.number = 151 group by q.total_cents`,
      );
      expect(draft.rows[0]).toEqual({ total: 53_000, items: 53_000 });

      // Mailing consent only where the demo has it; consent always has its date and source.
      const consent = await client.query(
        "select count(*) filter (where marketing_consent)::int as yes, count(*)::int as total from clients",
      );
      expect(consent.rows[0]).toEqual({ yes: 11, total: 28 });

      // Partners' clients: Studio Linha (itself and Larissa) and Bruna (Helena).
      const viaPartner = await client.query(
        "select p.name, count(*)::int as n from clients c join partners p on p.id = c.partner_id group by p.name order by p.name",
      );
      expect(viaPartner.rows).toEqual([
        { name: "Bruna Teixeira Arquitetura", n: 1 },
        { name: "Studio Linha", n: 2 },
      ]);

      // A second run refuses instead of doubling the data.
      await expect(seedDemo(db)).rejects.toThrow(/already has data/);
    }));
});
