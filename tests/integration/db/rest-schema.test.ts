import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { databaseUrl, errorCodeOf, rolledBack } from "./helpers";

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
afterAll(() => pool.end());

const part3b = [
  "cases",
  "checkins",
  "follow_ups",
  "inventory_items",
  "key_results",
  "message_queue",
  "message_templates",
  "metric_events",
  "objectives",
  "review_requests",
  "reviews",
  "sprints",
  "stock_movements",
  "tasks",
  "tool_assignments",
  "tools",
];
/** History: the app role adds rows but does not change or delete them (migration 0008). */
const appendOnly = ["checkins", "metric_events", "stock_movements"];

const CHECK = "23514";
const UNIQUE = "23505";

const TXID = "CPTEST0000000000000000000001";
const E2E = "E00416968202612071415TEST0000001";

/** First column `id` of the first row of `sql`. */
async function idOf(client: pg.PoolClient, sql: string, params: unknown[] = []): Promise<string> {
  return (await client.query(sql, params)).rows[0].id as string;
}

/** A city, an owner, an installer, a client and a paid-out order with a sent quote. */
async function fixture(client: pg.PoolClient) {
  const city = await idOf(
    client,
    "insert into cities (code, slug, name) values ('TST', 'test-city', 'Test') returning id",
  );
  const owner = await idOf(
    client,
    "insert into users (name, email, role) values ('Dono Teste', 'dono@test.example', 'owner') returning id",
  );
  const installer = await idOf(
    client,
    "insert into users (name, email, role) values ('Mestre Teste', 'mestre@test.example', 'installer') returning id",
  );
  const customer = await idOf(
    client,
    "insert into clients (name, phone_e164, city_id) values ('Cliente Teste', '+5547900000001', $1) returning id",
    [city],
  );
  const order = await idOf(
    client,
    "insert into orders (client_id, city_id, title, status) values ($1, $2, 'Teste', 'quote_sent') returning id",
    [customer, city],
  );
  const step = await idOf(
    client,
    "insert into price_steps (code, name, multiplier_bp, active_from) values ('base', 'Base', 10000, now()) returning id",
  );
  const quote = await idOf(
    client,
    `insert into quotes (order_id, price_step_id, subtotal_cents, total_cents, sent_at, valid_until)
       values ($1, $2, 80000, 80000, now(), now() + interval '7 days') returning id`,
    [order, step],
  );
  return { city, owner, installer, customer, order, step, quote };
}

describe("migrations (B-05b)", () => {
  it("created the tables of part 3b", async () => {
    const { rows } = await pool.query(
      "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
    );
    expect(rows.map((row) => row.table_name)).toEqual(expect.arrayContaining(part3b));
  });

  it("lets the app role read and write them, history tables only by adding rows", async () => {
    for (const table of part3b) {
      const { rows } = await pool.query(
        `select has_table_privilege('casaprumo_app', $1, 'SELECT, INSERT') as add,
                has_table_privilege('casaprumo_app', $1, 'UPDATE') as upd,
                has_table_privilege('casaprumo_app', $1, 'DELETE') as del`,
        [table],
      );
      const history = appendOnly.includes(table);
      expect({ table, ...rows[0] }).toEqual({ table, add: true, upd: !history, del: !history });
    }
  });

  it("links a stage's OKR set to a sprint", async () => {
    const { rows } = await pool.query(
      `select confrelid::regclass::text as target from pg_constraint
        where conrelid = 'stages'::regclass and contype = 'f'`,
    );
    expect(rows).toEqual([{ target: "sprints" }]);
  });

  it("is in the migration journal", () => {
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
      entries: { tag: string }[];
    };
    expect(journal.entries.map((e) => e.tag)).toEqual(
      expect.arrayContaining(["0007_core_schema_part_3b", "0008_schema_part_3b_history"]),
    );
  });
});

describe("messaging", () => {
  it("keeps one follow-up of each kind per quote, with the time of its state", () =>
    rolledBack(pool, async (client) => {
      const { quote } = await fixture(client);
      const followUp = (kind: string, status: string, sent: string | null, cancelled: string | null) =>
        errorCodeOf(
          client,
          `insert into follow_ups (quote_id, kind, due_at, status, sent_marked_at, cancelled_at)
             values ($1, $2, now() + interval '1 day', $3, $4, $5)`,
          [quote, kind, status, sent, cancelled],
        );
      expect(await followUp("retorno_24h", "sent_marked", null, null)).toBe(CHECK);
      expect(await followUp("retorno_24h", "pending", null, "2026-12-08T10:00:00Z")).toBe(CHECK);
      expect(await followUp("retorno_24h", "pending", null, null)).toBeNull();
      expect(await followUp("retorno_24h", "pending", null, null)).toBe(UNIQUE);
      expect(await followUp("ultimo_72h", "cancelled", null, "2026-12-08T10:00:00Z")).toBeNull();
    }));

  it("prepares only wa.me chats, with the times of opening and marking", () =>
    rolledBack(pool, async (client) => {
      const { customer } = await fixture(client);
      const chat = (link: string, status: string, opened: string | null, sent: string | null) =>
        errorCodeOf(
          client,
          `insert into message_queue (client_id, kind, rendered_text, wa_link, status, opened_at, sent_marked_at)
             values ($1, 'service', 'Olá!', $2, $3, $4, $5)`,
          [customer, link, status, opened, sent],
        );
      const at = "2026-12-04T13:00:00Z";
      expect(await chat("https://example.com/5547900000001", "prepared", null, null)).toBe(CHECK);
      expect(await chat("https://wa.me/5547900000001?text=Ol%C3%A1", "opened", null, null)).toBe(CHECK);
      expect(await chat("https://wa.me/5547900000001?text=Ol%C3%A1", "sent_marked", at, null)).toBe(CHECK);
      expect(await chat("https://wa.me/5547900000001?text=Ol%C3%A1", "prepared", null, null)).toBeNull();
      expect(await chat("https://wa.me/5547900000001?text=Ol%C3%A1", "sent_marked", at, at)).toBeNull();
    }));

  it("keeps template codes short and upper-case, once per language", () =>
    rolledBack(pool, async (client) => {
      const template = (code: string) =>
        errorCodeOf(
          client,
          "insert into message_templates (code, kind, name_ru, name_pt, body) values ($1, 'marketing', 'x', 'x', 'Olá, {nome}!')",
          [code],
        );
      expect(await template("aniv")).toBe(CHECK);
      expect(await template("ANIV")).toBeNull();
      expect(await template("ANIV")).toBe(UNIQUE);
    }));

  it("keeps one review request per order; received means sent, with its time and stars", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const request = (status: string, sent: string | null, received: string | null, rating: number | null) =>
        errorCodeOf(
          client,
          `insert into review_requests (order_id, due_at, status, sent_at, review_received_at, rating)
             values ($1, now(), $2, $3, $4, $5)`,
          [order, status, sent, received, rating],
        );
      const at = "2026-12-07T15:00:00Z";
      expect(await request("received", null, at, 5)).toBe(CHECK);
      expect(await request("sent", at, null, 5)).toBe(CHECK);
      expect(await request("received", at, at, 6)).toBe(CHECK);
      expect(await request("queued", null, null, null)).toBeNull();
      expect(await request("queued", null, null, null)).toBe(UNIQUE);
    }));
});

describe("service", () => {
  it("opens a case with an answer time after it, resolved with its time", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const kase = (sla: string, status: string, resolved: string | null) =>
        errorCodeOf(
          client,
          `insert into cases (order_id, type, status, opened_at, sla_due_at, description, resolved_at)
             values ($1, 'complaint', $2, '2026-12-05T21:00:00Z', $3, 'Trilho baixo', $4)`,
          [order, status, sla, resolved],
        );
      expect(await kase("2026-12-05T20:00:00Z", "open", null)).toBe(CHECK);
      expect(await kase("2026-12-06T21:00:00Z", "resolved", null)).toBe(CHECK);
      expect(await kase("2026-12-06T21:00:00Z", "open", "2026-12-06T10:00:00Z")).toBe(CHECK);
      expect(await kase("2026-12-06T21:00:00Z", "resolved", "2026-12-06T10:00:00Z")).toBeNull();
    }));

  it("takes 1 to 5 stars and each platform review once", () =>
    rolledBack(pool, async (client) => {
      const review = (rating: number, external: string | null) =>
        errorCodeOf(client, "insert into reviews (rating, external_id, received_at) values ($1, $2, now())", [
          rating,
          external,
        ]);
      expect(await review(0, null)).toBe(CHECK);
      expect(await review(6, null)).toBe(CHECK);
      expect(await review(5, "g-1")).toBeNull();
      expect(await review(4, "g-1")).toBe(UNIQUE);
      expect(await review(4, null)).toBeNull();
      expect(await review(4, null)).toBeNull();
    }));
});

describe("goals", () => {
  async function kr(client: pg.PoolClient, unit: string, target: number) {
    const sprint = await idOf(
      client,
      "insert into sprints (name, starts_on, ends_on) values ('Sprint 1', '2026-11-26', '2027-01-24') returning id",
    );
    const objective = await idOf(
      client,
      "insert into objectives (sprint_id, position, title_ru) values ($1, 1, 'Заказы') returning id",
      [sprint],
    );
    return idOf(
      client,
      "insert into key_results (objective_id, position, label_pt, unit, target_value) values ($1, 1, 'Pedidos', $2, $3) returning id",
      [objective, unit, target],
    );
  }

  it("needs a title in one language, a sprint that ends after it starts", () =>
    rolledBack(pool, async (client) => {
      expect(
        await errorCodeOf(
          client,
          "insert into sprints (name, starts_on, ends_on) values ('S', '2026-11-26', '2026-11-25')",
        ),
      ).toBe(CHECK);
      const sprint = await idOf(
        client,
        "insert into sprints (name, starts_on, ends_on) values ('S', '2026-11-26', '2027-01-24') returning id",
      );
      const objective = (ru: string | null, pt: string | null) =>
        errorCodeOf(
          client,
          "insert into objectives (sprint_id, position, title_ru, title_pt) values ($1, 1, $2, $3)",
          [sprint, ru, pt],
        );
      expect(await objective(null, null)).toBe(CHECK);
      expect(await objective(" ", null)).toBe(CHECK);
      expect(await objective(null, "Pedidos")).toBeNull();
    }));

  it("keeps a yes/no KR at 0 or 1, confidence 1–10 and scores within 1.0", () =>
    rolledBack(pool, async (client) => {
      const boolKr = await kr(client, "boolean", 1);
      expect(
        await errorCodeOf(client, "update key_results set current_value = 2 where id = $1", [boolKr]),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(client, "update key_results set confidence = 11 where id = $1", [boolKr]),
      ).toBe(CHECK);
      expect(
        await errorCodeOf(client, "update key_results set score_bp = 10001 where id = $1", [boolKr]),
      ).toBe(CHECK);
      const checkin = (score: number, confidence: number) =>
        errorCodeOf(
          client,
          "insert into checkins (kr_id, value, score_bp, confidence) values ($1, 1, $2, $3)",
          [boolKr, score, confidence],
        );
      expect(await checkin(10000, 0)).toBe(CHECK);
      expect(await checkin(-1, 7)).toBe(CHECK);
      expect(await checkin(10000, 7)).toBeNull();
    }));

  it("marks a task done with its time", () =>
    rolledBack(pool, async (client) => {
      const { owner } = await fixture(client);
      const task = (status: string, done: string | null) =>
        errorCodeOf(
          client,
          "insert into tasks (assignee_id, title_ru, status, done_at) values ($1, 'Позвонить', $2, $3)",
          [owner, status, done],
        );
      expect(await task("done", null)).toBe(CHECK);
      expect(await task("todo", "2026-12-07T14:00:00Z")).toBe(CHECK);
      expect(await task("done", "2026-12-07T14:00:00Z")).toBeNull();
    }));
});

describe("operations", () => {
  it("moves stock in the direction of its reason; job use names the job", () =>
    rolledBack(pool, async (client) => {
      const item = await idOf(
        client,
        "insert into inventory_items (code, name_ru, name_pt, unit_ru, unit_pt) values ('anchor-s6', 'Дюбели', 'Buchas', 'шт.', 'un.') returning id",
      );
      const move = (qty: number, reason: string, cost: number | null = null) =>
        errorCodeOf(
          client,
          "insert into stock_movements (item_id, qty, reason, unit_cost_cents) values ($1, $2, $3, $4)",
          [item, qty, reason, cost],
        );
      expect(await move(0, "adjustment")).toBe(CHECK);
      expect(await move(-5, "purchase")).toBe(CHECK);
      expect(await move(-5, "job_use")).toBe(CHECK);
      expect(await move(10, "opening", 15)).toBe(CHECK);
      expect(await move(100, "opening")).toBeNull();
      expect(await move(50, "purchase", 15)).toBeNull();
      expect(await move(-3, "adjustment")).toBeNull();
      const onHand = await client.query(
        "select sum(qty)::int as qty from stock_movements where item_id = $1",
        [item],
      );
      expect(onHand.rows[0].qty).toBe(147);
    }));

  it("lets one person hold a tool at a time", () =>
    rolledBack(pool, async (client) => {
      const { owner, installer } = await fixture(client);
      const tool = await idOf(
        client,
        "insert into tools (name_ru, name_pt, serial) values ('Перфоратор', 'Furadeira', 'GBH-1') returning id",
      );
      expect(
        await errorCodeOf(client, "insert into tools (name_ru, name_pt, serial) values ('x', 'x', 'GBH-1')"),
      ).toBe(UNIQUE);
      const issue = (user: string, returned: string | null) =>
        errorCodeOf(
          client,
          "insert into tool_assignments (tool_id, user_id, issued_at, returned_at) values ($1, $2, '2026-11-02T11:00:00Z', $3)",
          [tool, user, returned],
        );
      expect(await issue(installer, "2026-11-01T11:00:00Z")).toBe(CHECK);
      expect(await issue(installer, null)).toBeNull();
      expect(await issue(owner, null)).toBe(UNIQUE);
      await client.query(
        "update tool_assignments set returned_at = '2026-11-20T21:00:00Z' where tool_id = $1",
        [tool],
      );
      expect(await issue(owner, null)).toBeNull();
    }));
});

describe("metric events", () => {
  it("counts a step once per idempotency key; order steps carry the order, payments their amount", () =>
    rolledBack(pool, async (client) => {
      const { order } = await fixture(client);
      const event = (stage: string, orderId: string | null, value: number | null, key: string | null) =>
        errorCodeOf(
          client,
          "insert into metric_events (stage, order_id, value_cents, source, idempotency_key) values ($1, $2, $3, 'webhook', $4)",
          [stage, orderId, value, key],
        );
      expect(await event("quote_sent", null, null, null)).toBe(CHECK);
      expect(await event("paid", order, null, null)).toBe(CHECK);
      expect(await event("paid", order, 80000, "paid:1")).toBeNull();
      expect(await event("paid", order, 80000, "paid:1")).toBe(UNIQUE);
      expect(await event("dialog_started", null, null, null)).toBeNull();
    }));
});

describe("a full order lifecycle", () => {
  it("goes lead → quote → order → job → Pix payment → review and can commit", () =>
    rolledBack(pool, async (client) => {
      const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
      const id = (sql: string, params: unknown[] = []) => idOf(client, sql, params);

      // Lead: a WhatsApp dialog from an Instagram ad, in Blumenau.
      const city = await id(
        "insert into cities (code, slug, name) values ('TST', 'test-city', 'Test') returning id",
      );
      const owner = await id(
        "insert into users (name, email, role) values ('Dono Teste', 'dono@test.example', 'owner') returning id",
      );
      const installer = await id(
        "insert into users (name, email, role) values ('Mestre Teste', 'mestre@test.example', 'installer') returning id",
      );
      const customer = await id(
        `insert into clients (name, phone_e164, city_id, source, campaign_code)
           values ('Cliente Teste', '+5547900000001', $1, 'ig_ads', 'IG03') returning id`,
        [city],
      );
      const lead = await id(
        "insert into leads (client_id, source, campaign_code, first_message_at) values ($1, 'ig_ads', 'IG03', now()) returning id",
        [customer],
      );
      const funnel = (stage: string, extra: { order?: string; value?: number; key?: string } = {}) =>
        q(
          `insert into metric_events (stage, channel, campaign_code, city_id, client_id, lead_id, order_id, value_cents, source, idempotency_key)
             values ($1, 'ig_ads', 'IG03', $2, $3, $4, $5, $6, 'app', $7)`,
          [stage, city, customer, lead, extra.order ?? null, extra.value ?? null, extra.key ?? null],
        );
      await funnel("dialog_started");
      await funnel("lead_qualified");

      // Quote: one service line, sent; follow-ups at +24 h and +72 h.
      const order = await id(
        "insert into orders (client_id, lead_id, city_id, title, created_by) values ($1, $2, $3, '3 cortinas', $4) returning id",
        [customer, lead, city, owner],
      );
      const service = await id(
        "insert into services (code, name_ru, name_pt, base_price_cents, b2b_price_cents) values ('rail', 'Карниз', 'Trilho', 30000, 25000) returning id",
      );
      const step = await id(
        "insert into price_steps (code, name, multiplier_bp, active_from) values ('base', 'Base', 10000, now()) returning id",
      );
      const quote = await id(
        `insert into quotes (order_id, price_step_id, subtotal_cents, travel_fee_cents, total_cents, target_ok, sent_at, valid_until)
           values ($1, $2, 90000, 8000, 98000, true, now(), now() + interval '7 days') returning id`,
        [order, step],
      );
      await q(
        "insert into quote_items (quote_id, position, service_id, qty, unit_price_cents) values ($1, 0, $2, 3, 30000)",
        [quote, service],
      );
      await q("update orders set status = 'quote_sent' where id = $1", [order]);
      await q(
        `insert into follow_ups (quote_id, kind, due_at) values
           ($1, 'retorno_24h', now() + interval '1 day'), ($1, 'ultimo_72h', now() + interval '3 days')`,
        [quote],
      );
      await funnel("quote_sent", { order, value: 98000 });

      // The client agrees: follow-ups cancelled, job scheduled with the installer.
      await q("update quotes set response = 'accepted', responded_at = now() where id = $1", [quote]);
      await q(
        "update follow_ups set status = 'cancelled', cancelled_at = now() where quote_id = $1 and status = 'pending'",
        [quote],
      );
      await q(
        "update orders set status = 'job_scheduled', final_amount_cents = 98000, scheduled_at = now() where id = $1",
        [order],
      );
      await q("update leads set status = 'converted' where id = $1", [lead]);
      await funnel("quote_accepted", { order, value: 98000 });
      await q("insert into order_installers (order_id, user_id) values ($1, $2)", [order, installer]);

      // Job: Start and Finish, consumables used; the Pix charge is created at Finish.
      const job = await id(
        `insert into jobs (order_id, installer_id, scheduled_at, started_at, finished_at, photos_before, photos_after)
           values ($1, $2, now(), now(), now() + interval '2 hours', 2, 2) returning id`,
        [order, installer],
      );
      const item = await id(
        "insert into inventory_items (code, name_ru, name_pt, unit_ru, unit_pt, cost_cents) values ('anchor-s6', 'Дюбели', 'Buchas', 'шт.', 'un.', 15) returning id",
      );
      await q("insert into stock_movements (item_id, qty, reason, user_id) values ($1, 100, 'opening', $2)", [
        item,
        owner,
      ]);
      await q(
        "insert into stock_movements (item_id, qty, reason, job_id, user_id) values ($1, -12, 'job_use', $2, $3)",
        [item, job, installer],
      );
      const charge = await id(
        "insert into pix_charges (order_id, txid, amount_cents, expires_at) values ($1, $2, 98000, now() + interval '1 day') returning id",
        [order, TXID],
      );
      await q("update orders set status = 'awaiting_payment' where id = $1", [order]);

      // Payment: the webhook confirms the Pix; charge, order, ledger and funnel move together.
      const payment = await id(
        `insert into payments (order_id, pix_charge_id, method, amount_cents, status, txid, e2e_id, paid_at)
           values ($1, $2, 'pix', 98000, 'confirmed', $3, $4, now()) returning id`,
        [order, charge, TXID, E2E],
      );
      await q("update pix_charges set status = 'paid', paid_at = now() where id = $1", [charge]);
      await q("update orders set status = 'paid', paid_at = now(), payment_method = 'pix' where id = $1", [
        order,
      ]);
      await q(
        `insert into ledger_entries (type, category, amount_cents, date, method, description, order_id, payment_id)
           values ('income', 'services', 98000, current_date, 'pix', 'Pedido teste', $1, $2)`,
        [order, payment],
      );
      await funnel("paid", { order, value: 98000, key: `paid:${payment}` });

      // Review: requested +2 h after payment, the client leaves 5 stars.
      const request = await id(
        "insert into review_requests (order_id, due_at) values ($1, now() + interval '2 hours') returning id",
        [order],
      );
      const template = await id(
        `insert into message_templates (code, kind, name_ru, name_pt, body, variables)
           values ('AVALIACAO', 'service', 'Просьба об отзыве', 'Pedido de avaliação', 'Olá, {nome}! Pode nos avaliar?', '{nome}') returning id`,
      );
      const chat = await id(
        `insert into message_queue (client_id, template_id, order_id, kind, rendered_text, wa_link, status, opened_at, sent_marked_at)
           values ($1, $2, $3, 'service', 'Olá, Cliente! Pode nos avaliar?', 'https://wa.me/5547900000001?text=Ol%C3%A1', 'sent_marked', now(), now())
           returning id`,
        [customer, template, order],
      );
      await q("update review_requests set status = 'sent', sent_at = now(), message_id = $2 where id = $1", [
        request,
        chat,
      ]);
      await q("update orders set review_status = 'sent' where id = $1", [order]);
      const review = await id(
        "insert into reviews (external_id, order_id, client_id, rating, author_masked, received_at) values ('g-test-1', $1, $2, 5, 'Cli***', now()) returning id",
        [order, customer],
      );
      await q(
        "update review_requests set status = 'received', review_received_at = now(), review_id = $2, rating = 5 where id = $1",
        [request, review],
      );
      await q("update orders set review_status = 'received' where id = $1", [order]);
      await funnel("review_5star", { order });

      // The deferred checks (paid ⇔ confirmed payments, no open charge) pass: it would commit.
      await q("SET CONSTRAINTS ALL IMMEDIATE");

      const state = await q(
        `select o.status::text as order, c.status::text as charge, r.status::text as request,
                (select count(*)::int from follow_ups f where f.quote_id = $2 and f.status = 'cancelled') as cancelled,
                (select sum(qty)::int from stock_movements where item_id = $3) as stock
           from orders o join pix_charges c on c.order_id = o.id join review_requests r on r.order_id = o.id
          where o.id = $1`,
        [order, quote, item],
      );
      expect(state.rows[0]).toEqual({
        order: "paid",
        charge: "paid",
        request: "received",
        cancelled: 2,
        stock: 88,
      });

      // One transaction: ts and created_at tie, and UUIDv7 ids are random within a millisecond,
      // so the funnel stage (an enum in funnel order, not its text) breaks the tie instead of the id.
      const steps = await q(
        "select stage::text from metric_events where lead_id = $1 order by ts, created_at, metric_events.stage",
        [lead],
      );
      expect(steps.rows.map((r) => r.stage)).toEqual([
        "dialog_started",
        "lead_qualified",
        "quote_sent",
        "quote_accepted",
        "paid",
        "review_5star",
      ]);
    }));
});

describe("demo seed: part 3b (npm run db:seed)", () => {
  it("loads the sprint OKRs, tasks, cases, messaging, follow-ups and stock as the screens show them", () =>
    rolledBack(pool, async (client) => {
      const db = drizzle({ client, schema });
      const counts = await seedDemo(db);
      expect(counts).toMatchObject({
        objectives: 4,
        keyResults: 7,
        tasks: 8,
        cases: 2,
        reviews: 1,
        messageTemplates: 6,
        messageQueue: 4,
        followUps: 4,
        inventoryItems: 5,
        stockMovements: 5,
      });

      // Sprint 1: 26/11 for 60 days, and stage 0 points to it.
      const sprint = await client.query(
        "select s.starts_on::text, s.ends_on::text from sprints s join stages g on g.okr_set_id = s.id",
      );
      expect(sprint.rows).toEqual([{ starts_on: "2026-11-26", ends_on: "2027-01-24" }]);

      // KRs in their stored units: paid orders 7 of 25, ticket R$ 812 of 750, conversion 31% of 25% in bp.
      const krs = await client.query(
        "select label_pt, unit::text, current_value::int as now, target_value::int as target from key_results where label_pt in ('Pedidos pagos', 'Ticket médio', 'Contato → orçamento') order by label_pt",
      );
      expect(krs.rows).toEqual([
        { label_pt: "Contato → orçamento", unit: "percent", now: 3100, target: 2500 },
        { label_pt: "Pedidos pagos", unit: "count", now: 7, target: 25 },
        { label_pt: "Ticket médio", unit: "moneyCents", now: 81_200, target: 75_000 },
      ]);

      // One open complaint (#0125) and one resolved warranty case (#0126).
      const cases = await client.query(
        "select o.number, c.type::text, c.status::text from cases c join orders o on o.id = c.order_id order by o.number",
      );
      expect(cases.rows).toEqual([
        { number: 125, type: "complaint", status: "open" },
        { number: 126, type: "warranty", status: "resolved" },
      ]);

      // Follow-ups still due: Carlos's +72 h and both of Ana's.
      const due = await client.query("select count(*)::int as n from follow_ups where status = 'pending'");
      expect(due.rows[0].n).toBe(3);

      // The REVISAO mailing went only to clients with consent; Camila's chat was opened, not marked.
      const mailing = await client.query(
        `select c.marketing_consent as consent, q.status::text from message_queue q join clients c on c.id = q.client_id
          where q.campaign = 'REVISAO' order by q.created_at`,
      );
      expect(mailing.rows.every((r) => r.consent)).toBe(true);
      expect(mailing.rows.map((r) => r.status)).toEqual([
        "sent_marked",
        "sent_marked",
        "sent_marked",
        "opened",
      ]);

      // Stock on hand = opening counts (installer app: 120 anchors S6, 6 toggle anchors under 10).
      const low = await client.query(
        `select i.code from inventory_items i join stock_movements m on m.item_id = i.id
          group by i.code, i.min_qty having sum(m.qty) <= i.min_qty order by i.code`,
      );
      expect(low.rows.map((r) => r.code)).toEqual(["anchor-toggle-8", "screw-42x40"]);

      // #0131 has its 5-star review back.
      const review = await client.query(
        "select r.status::text, r.rating from review_requests r join orders o on o.id = r.order_id where o.number = 131",
      );
      expect(review.rows).toEqual([{ status: "received", rating: 5 }]);

      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    }));
});
