import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import {
  assertDraftCurrent,
  priceQuote,
  QuoteError,
  saveOrderQuoteDraft,
  saveOrderQuoteDraftAudited,
  QUOTE_RULES_KEY,
  saveQuoteDraft,
  TRAVEL_KEY,
  WASHING_KEY,
  type QuoteAuditEvent,
  type QuoteInput,
} from "@/server/quotes";
import { rolePermissionRows } from "@/lib/permissions";
import { auditContextFromRequest } from "@/server/audit";
import { databaseUrl, rolledBack } from "../db/helpers";

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
afterAll(() => pool.end());

const AT = new Date("2026-12-15T15:00:00Z");
const rules = {
  targetTicketCents: 75_000,
  highCeilingBp: 3_000,
  porcelainPerPointCents: 8_000,
  urgentBp: 2_500,
  validityDays: 7,
};
const DAY = 86_400_000;
const none = { highCeiling: false, porcelainPoints: 0, urgent: false };

/** Audit recorder in place of B-03's `withAudit`: keeps what the service records. */
function recorder() {
  const events: QuoteAuditEvent[] = [];
  return { events, record: (e: QuoteAuditEvent) => void events.push(e) };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof QuoteError ? error.code : `other: ${(error as Error).message}`;
  }
  return undefined;
}

/** People, a city with a travel fee, B2C and B2B clients with orders, a price list, steps and settings. */
async function fixture(client: pg.PoolClient) {
  const one = async (sql: string, params: unknown[] = []) =>
    (await client.query(sql, params)).rows[0].id as string;
  const user = (name: string, role: string, status = "active") =>
    one("insert into users (name, email, role, status) values ($1, $2, $3, $4) returning id", [
      name,
      `${name.toLowerCase().replace(/\W/g, "")}@test.example`,
      role,
      status,
    ]);
  const owner = await user("Dono Teste", "owner");
  const manager = await user("Gerente Teste", "manager");
  const formerManager = await user("Ex Gerente", "manager", "inactive");
  const installer = await user("Mestre Teste", "installer");
  const city = await one(
    "insert into cities (code, slug, name) values ('TST', 'test-city', 'Test') returning id",
  );
  const b2c = await one(
    "insert into clients (name, phone_e164, city_id) values ('Cliente B2C', '+5547900000001', $1) returning id",
    [city],
  );
  const b2b = await one(
    "insert into clients (name, phone_e164, city_id, channel) values ('Loja B2B', '+5547900000002', $1, 'B2B') returning id",
    [city],
  );
  const order = (clientId: string, extra = "", values: unknown[] = []) =>
    one(
      `insert into orders (client_id, city_id, title${extra ? ", " + extra : ""}) values ($1, $2, 'Teste'${values.map((_, i) => `, $${i + 3}`).join("")}) returning id`,
      [clientId, city, ...values],
    );
  const orderB2C = await order(b2c);
  const orderB2B = await order(b2b);
  const lostOrder = await order(b2c, "status, lost_reason", ["lost", "too_expensive"]);
  const service = (
    code: string,
    base: number,
    b2bPrice: number,
    flags: { upsell?: boolean; combo?: boolean; active?: boolean } = {},
  ) =>
    one(
      `insert into services (code, name_ru, name_pt, base_price_cents, b2b_price_cents, upsell, combo, active)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [code, code, code, base, b2bPrice, flags.upsell ?? false, flags.combo ?? false, flags.active ?? true],
    );
  const tv = await service("tv-test", 38_000, 32_000);
  const blind = await service("blind-test", 15_000, 12_000);
  const odd = await service("odd-test", 1_002, 1_001);
  const shelves = await service("shelves-test", 25_000, 20_000, { upsell: true });
  const combo = await service("combo-test", 119_000, 99_000, { upsell: true, combo: true });
  const retired = await service("retired-test", 10_000, 9_000, { active: false });
  const step = (code: string, bp: number, from: Date, to: Date | null = null) =>
    one(
      "insert into price_steps (code, name, multiplier_bp, active_from, active_to) values ($1, $2, $3, $4, $5) returning id",
      [code, code, bp, from, to],
    );
  const start = new Date(AT.getTime() - 20 * DAY);
  await step("base", 10_000, start);
  await step("plus20", 12_000, start);
  // +40 ran last week and ended; +60 starts next week.
  await step("plus40", 14_000, start, new Date(AT.getTime() - DAY));
  await step("plus60", 16_000, new Date(AT.getTime() + 7 * DAY));
  await step("b2b", 10_000, start);
  await client.query("insert into settings (key, value, effective_from) values ($1, $2, $3), ($4, $5, $3)", [
    QUOTE_RULES_KEY,
    JSON.stringify(rules),
    start,
    TRAVEL_KEY,
    JSON.stringify({ "test-city": { feeCents: 5_000, costCents: 3_500 } }),
  ]);
  const db = drizzle({ client, schema });
  // The default role matrix (B-10): pricing a quote is an edit of Orders.
  await db.insert(schema.rolePermissions).values(rolePermissionRows());
  return {
    db,
    owner,
    manager,
    formerManager,
    installer,
    orderB2C,
    orderB2B,
    lostOrder,
    tv,
    blind,
    odd,
    shelves,
    combo,
    retired,
  };
}

describe("quote engine on the server (B-15)", () => {
  it("saves a draft priced from the database: subtotal = Σ lines, total = subtotal + modifiers + travel", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const audit = recorder();
      const input: QuoteInput = {
        orderId: f.orderB2C,
        priceStep: "plus20",
        items: [
          { serviceId: f.tv, qty: 1, ptPhrase: 'a TV 65" com cabos embutidos' },
          { serviceId: f.blind, qty: 2, note: "sala" },
        ],
        modifiers: { highCeiling: true, porcelainPoints: 1, urgent: false },
      };
      const saved = await saveQuoteDraft(f.db, audit, f.owner, input, AT);

      // +20: 456 + 2 × 180 = 816; high ceiling 30% = 244,80; porcelain 80; travel 50.
      expect(saved).toMatchObject({
        created: true,
        channel: "B2C",
        priceStep: "plus20",
        itemsSubtotalCents: 81_600,
        highCeilingCents: 24_480,
        porcelainCents: 8_000,
        urgentCents: 0,
        modifiersCents: 32_480,
        travelFeeCents: 5_000,
        totalCents: 119_080,
        targetOk: true,
        upsells: [],
      });

      const { rows: quote } = await client.query(
        `select q.subtotal_cents::int as subtotal, q.modifiers_cents::int as modifiers, q.travel_fee_cents::int as travel,
                q.total_cents::int as total, q.target_ok, q.modifiers as chosen, q.created_by, q.sent_at, s.code::text as step
           from quotes q join price_steps s on s.id = q.price_step_id where q.id = $1`,
        [saved.quoteId],
      );
      expect(quote[0]).toEqual({
        subtotal: 81_600,
        modifiers: 32_480,
        travel: 5_000,
        total: 119_080,
        target_ok: true,
        chosen: { highCeiling: true, porcelainPoints: 1, urgent: false },
        created_by: f.owner,
        sent_at: null,
        step: "plus20",
      });
      const { rows: lines } = await client.query(
        `select position, qty, unit_price_cents::int as unit, note, pt_phrase from quote_items where quote_id = $1 order by position`,
        [saved.quoteId],
      );
      expect(lines).toEqual([
        { position: 0, qty: 1, unit: 45_600, note: null, pt_phrase: 'a TV 65" com cabos embutidos' },
        { position: 1, qty: 2, unit: 18_000, note: "sala", pt_phrase: null },
      ]);
      expect(lines.reduce((s, l) => s + l.qty * l.unit, 0)).toBe(quote[0].subtotal);

      expect(audit.events).toHaveLength(1);
      expect(audit.events[0]).toMatchObject({
        section: "orders",
        action: "create",
        entityType: "quote",
        entityId: saved.quoteId,
        diff: { before: null, after: { priceStep: "plus20", totalCents: 119_080 } },
      });
      expect(audit.events[0].summaryRu).toMatch(/^Создана смета заказа #\d{4}: R\$\s1\.190,80$/);
    }));

  it("rounds half a centavo away from zero, per unit and per modifier", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      await client.query("update price_steps set multiplier_bp = 12500 where code = 'plus20'");
      const priced = await priceQuote(
        f.db,
        f.manager,
        {
          orderId: f.orderB2C,
          priceStep: "plus20",
          items: [{ serviceId: f.odd, qty: 3 }],
          modifiers: { highCeiling: true, porcelainPoints: 0, urgent: true },
        },
        AT,
      );
      // 1.002 × 1,25 = 1.252,5 → 1.253; × 3 = 3.759; 30% = 1.127,7 → 1.128; 25% = 939,75 → 940.
      expect(priced.lines[0].unitPriceCents).toBe(1_253);
      expect(priced).toMatchObject({ itemsSubtotalCents: 3_759, highCeilingCents: 1_128, urgentCents: 940 });
      expect(priced.totalCents).toBe(3_759 + 1_128 + 940 + 5_000);
    }));

  it("prices without saving, with the target gap and upsells", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const priced = await priceQuote(
        f.db,
        f.manager,
        {
          orderId: f.orderB2C,
          priceStep: "base",
          items: [
            { serviceId: f.tv, qty: 1 },
            { serviceId: f.blind, qty: 1 },
          ],
          modifiers: none,
        },
        AT,
      );
      // 530 + travel 50 = 580: R$ 170 short of R$ 750.
      expect(priced).toMatchObject({ totalCents: 58_000, targetOk: false, gapToTargetCents: 17_000 });
      expect(priced.upsells.map((u) => [u.serviceCode, u.priceCents, u.totalAfterCents])).toEqual([
        ["shelves-test", 25_000, 83_000],
        ["combo-test", 119_000, 124_000],
      ]);
      const { rows } = await client.query("select count(*)::int as n from quotes");
      expect(rows[0].n).toBe(0);
    }));

  it("prices B2B clients at B2B prices and keeps them off the B2C steps", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const items = [
        { serviceId: f.tv, qty: 1 },
        { serviceId: f.blind, qty: 1 },
      ];
      const saved = await saveQuoteDraft(
        f.db,
        recorder(),
        f.owner,
        { orderId: f.orderB2B, items, modifiers: none },
        AT,
      );
      expect(saved).toMatchObject({
        channel: "B2B",
        priceStep: "b2b",
        itemsSubtotalCents: 44_000,
        totalCents: 49_000,
      });
      expect(
        await codeOf(
          saveQuoteDraft(
            f.db,
            recorder(),
            f.owner,
            { orderId: f.orderB2B, priceStep: "plus20", items, modifiers: none },
            AT,
          ),
        ),
      ).toBe("PRICE_STEP_NOT_ALLOWED");
      expect(
        await codeOf(
          saveQuoteDraft(
            f.db,
            recorder(),
            f.owner,
            { orderId: f.orderB2C, priceStep: "b2b", items, modifiers: none },
            AT,
          ),
        ),
      ).toBe("PRICE_STEP_NOT_ALLOWED");
    }));

  it("needs a B2C step that is in force at the moment of the quote", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const base = { orderId: f.orderB2C, items: [{ serviceId: f.tv, qty: 1 }], modifiers: none };
      expect(await codeOf(saveQuoteDraft(f.db, recorder(), f.owner, base, AT))).toBe("PRICE_STEP_REQUIRED");
      expect(
        await codeOf(saveQuoteDraft(f.db, recorder(), f.owner, { ...base, priceStep: "plus40" }, AT)),
      ).toBe("PRICE_STEP_NOT_ACTIVE");
      expect(
        await codeOf(saveQuoteDraft(f.db, recorder(), f.owner, { ...base, priceStep: "plus60" }, AT)),
      ).toBe("PRICE_STEP_NOT_ACTIVE");
    }));

  it("changes a draft: replaces its lines, keeps its step after the step ended, journals before and after", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const first = await saveQuoteDraft(
        f.db,
        recorder(),
        f.owner,
        { orderId: f.orderB2C, priceStep: "plus20", items: [{ serviceId: f.tv, qty: 1 }], modifiers: none },
        AT,
      );
      await client.query("update price_steps set active_to = $1 where code = 'plus20'", [
        new Date(AT.getTime() + 1000),
      ]);
      const audit = recorder();
      const later = new Date(AT.getTime() + DAY);
      const changed = await saveQuoteDraft(
        f.db,
        audit,
        f.manager,
        {
          orderId: f.orderB2C,
          quoteId: first.quoteId,
          items: [
            { serviceId: f.blind, qty: 1 },
            { serviceId: f.shelves, qty: 1 },
          ],
          modifiers: { ...none, urgent: true },
        },
        later,
      );
      // Still at +20: 180 + 300 = 480; urgent 25% = 120; travel 50.
      expect(changed).toMatchObject({
        created: false,
        quoteId: first.quoteId,
        priceStep: "plus20",
        totalCents: 65_000,
      });
      const { rows } = await client.query(
        "select count(*)::int as quotes, (select count(*)::int from quote_items) as lines from quotes",
      );
      expect(rows[0]).toEqual({ quotes: 1, lines: 2 });
      expect(audit.events[0]).toMatchObject({
        action: "update",
        diff: {
          before: { totalCents: 50_600, items: [{ serviceCode: "tv-test", qty: 1, unitPriceCents: 45_600 }] },
          after: { totalCents: 65_000, modifiers: { urgent: true } },
        },
      });
      expect(audit.events[0].summaryRu).toMatch(/R\$\s506,00 → R\$\s650,00$/);
    }));

  it("never changes a sent quote or another order's quote", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const input = {
        orderId: f.orderB2C,
        priceStep: "base" as const,
        items: [{ serviceId: f.tv, qty: 1 }],
        modifiers: none,
      };
      const saved = await saveQuoteDraft(f.db, recorder(), f.owner, input, AT);
      expect(
        await codeOf(
          saveQuoteDraft(
            f.db,
            recorder(),
            f.owner,
            { ...input, orderId: f.orderB2B, quoteId: saved.quoteId },
            AT,
          ),
        ),
      ).toBe("QUOTE_NOT_FOUND");
      await client.query("update quotes set sent_at = $1, valid_until = $2 where id = $3", [
        AT,
        new Date(AT.getTime() + 7 * DAY),
        saved.quoteId,
      ]);
      expect(
        await codeOf(saveQuoteDraft(f.db, recorder(), f.owner, { ...input, quoteId: saved.quoteId }, AT)),
      ).toBe("QUOTE_ALREADY_SENT");
    }));

  it("follows the role matrix: a manager without edit rights on Orders may not quote (B-10)", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const input = {
        orderId: f.orderB2C,
        priceStep: "base" as const,
        items: [{ serviceId: f.tv, qty: 1 }],
        modifiers: none,
      };
      expect((await priceQuote(f.db, f.manager, input, AT)).totalCents).toBeGreaterThan(0);
      await client.query(
        "update role_permissions set can_edit = false where role = 'manager' and module = 'orders'",
      );
      expect(await codeOf(priceQuote(f.db, f.manager, input, AT))).toBe("FORBIDDEN");
      // The owner keeps every right whatever the rows say.
      await client.query("delete from role_permissions where role = 'owner'");
      expect((await priceQuote(f.db, f.owner, input, AT)).totalCents).toBeGreaterThan(0);
    }));

  it("lets only an active owner or manager quote, and only on an open order", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const input = {
        orderId: f.orderB2C,
        priceStep: "base" as const,
        items: [{ serviceId: f.tv, qty: 1 }],
        modifiers: none,
      };
      expect(await codeOf(saveQuoteDraft(f.db, recorder(), f.installer, input, AT))).toBe("FORBIDDEN");
      expect(await codeOf(saveQuoteDraft(f.db, recorder(), f.formerManager, input, AT))).toBe("FORBIDDEN");
      expect(await codeOf(priceQuote(f.db, f.installer, input, AT))).toBe("FORBIDDEN");
      expect(
        await codeOf(saveQuoteDraft(f.db, recorder(), f.owner, { ...input, orderId: f.lostOrder }, AT)),
      ).toBe("ORDER_CLOSED");
      expect(
        await codeOf(
          saveQuoteDraft(
            f.db,
            recorder(),
            f.owner,
            { ...input, orderId: "0193f0a0-0000-7000-8000-000000000000" },
            AT,
          ),
        ),
      ).toBe("ORDER_NOT_FOUND");
      expect((await saveQuoteDraft(f.db, recorder(), f.manager, input, AT)).created).toBe(true);
    }));

  it("refuses bad input, unknown and retired services, and records nothing", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const audit = recorder();
      const input = {
        orderId: f.orderB2C,
        priceStep: "base" as const,
        items: [{ serviceId: f.tv, qty: 1 }],
        modifiers: none,
      };
      expect(
        await codeOf(
          saveQuoteDraft(f.db, audit, f.owner, { ...input, items: [{ serviceId: f.tv, qty: 0 }] }, AT),
        ),
      ).toBe("INVALID_INPUT");
      expect(
        await codeOf(
          saveQuoteDraft(f.db, audit, f.owner, { ...input, modifiers: { ...none, porcelainPoints: -1 } }, AT),
        ),
      ).toBe("INVALID_INPUT");
      // Prices are never taken from the caller.
      expect(
        await codeOf(
          saveQuoteDraft(
            f.db,
            audit,
            f.owner,
            { ...input, items: [{ serviceId: f.tv, qty: 1, unitPriceCents: 1 }] } as unknown as QuoteInput,
            AT,
          ),
        ),
      ).toBe("INVALID_INPUT");
      expect(
        await codeOf(
          saveQuoteDraft(f.db, audit, f.owner, { ...input, items: [{ serviceId: f.retired, qty: 1 }] }, AT),
        ),
      ).toBe("SERVICE_INACTIVE");
      expect(
        await codeOf(
          saveQuoteDraft(
            f.db,
            audit,
            f.owner,
            { ...input, items: [{ serviceId: "0193f0a0-0000-7000-8000-000000000001", qty: 1 }] },
            AT,
          ),
        ),
      ).toBe("SERVICE_NOT_FOUND");
      expect(audit.events).toEqual([]);
      const { rows } = await client.query("select count(*)::int as n from quotes");
      expect(rows[0].n).toBe(0);
    }));

  it("reads the settings in force at the moment, and stops on a broken one", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const input = {
        orderId: f.orderB2C,
        priceStep: "base" as const,
        items: [{ serviceId: f.tv, qty: 1 }],
        modifiers: none,
      };
      // A newer target from yesterday wins; one from tomorrow does not count yet.
      await client.query(
        "insert into settings (key, value, version, effective_from) values ($1, $2, 2, $3), ($1, $4, 3, $5)",
        [
          QUOTE_RULES_KEY,
          JSON.stringify({ ...rules, targetTicketCents: 40_000 }),
          new Date(AT.getTime() - DAY),
          JSON.stringify({ ...rules, targetTicketCents: 99_000 }),
          new Date(AT.getTime() + DAY),
        ],
      );
      const priced = await priceQuote(f.db, f.owner, input, AT);
      expect(priced).toMatchObject({ targetTicketCents: 40_000, targetOk: true, totalCents: 43_000 });

      await client.query(
        "insert into settings (key, value, version, effective_from) values ($1, $2, 4, $3)",
        [QUOTE_RULES_KEY, JSON.stringify({ ...rules, urgentBp: "25%" }), new Date(AT.getTime() - 1000)],
      );
      expect(await codeOf(priceQuote(f.db, f.owner, input, AT))).toBe("SETTINGS_INVALID");

      // A row that holds only some rules is refused, not filled from code defaults.
      await client.query(
        "insert into settings (key, value, version, effective_from) values ($1, $2, 5, $3)",
        [QUOTE_RULES_KEY, JSON.stringify({ targetTicketCents: 40_000 }), new Date(AT.getTime() - 500)],
      );
      expect(await codeOf(priceQuote(f.db, f.owner, input, AT))).toBe("SETTINGS_INVALID");
    }));

  it("washing: minimum order stored apart, no ceiling or porcelain, a new minimum outdates the draft (B-50)", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const { rows } = await client.query(
        `insert into services (code, name_ru, name_pt, unit, work, base_price_cents, b2b_price_cents)
         values ('wall-test', 'wall-test', 'wall-test', 'square_meter', 'washing', 600, 500) returning id`,
      );
      const wall = rows[0].id as string;
      await client.query("set local role casaprumo_app");
      const audit = recorder();
      const input: QuoteInput = {
        orderId: f.orderB2C,
        priceStep: "base",
        items: [{ serviceId: wall, qty: 30 }],
        modifiers: { highCeiling: true, porcelainPoints: 3, urgent: true },
      };
      const stored = async (quoteId: string) =>
        (
          await client.query(
            `select subtotal_cents::int as subtotal, modifiers_cents::int as modifiers,
                    minimum_top_up_cents::int as top_up, travel_fee_cents::int as travel, total_cents::int as total
               from quotes where id = $1`,
            [quoteId],
          )
        ).rows[0];

      // 30 m² × R$ 6 = R$ 180, urgent 25 % = R$ 45: R$ 25 short of R$ 250; travel R$ 50 on top.
      const saved = await saveQuoteDraft(f.db, audit, f.owner, input, AT);
      expect(saved).toMatchObject({ highCeilingCents: 0, porcelainCents: 0, minimumTopUpCents: 2_500 });
      expect(await stored(saved.quoteId)).toEqual({
        subtotal: 18_000,
        modifiers: 4_500,
        top_up: 2_500,
        travel: 5_000,
        total: 30_000,
      });
      expect(audit.events[0].diff).toMatchObject({ after: { minimumTopUpCents: 2_500, totalCents: 30_000 } });
      // The same save again changes nothing, and the draft may go to the client.
      const again = { ...input, quoteId: saved.quoteId };
      expect((await saveQuoteDraft(f.db, audit, f.owner, again, AT)).changed).toBe(false);
      await assertDraftCurrent(f.db, saved.quoteId, AT);

      // An installation line of R$ 150 counts towards the minimum and takes the ceiling and porcelain.
      const mixed = await saveQuoteDraft(
        f.db,
        audit,
        f.owner,
        { ...again, items: [...input.items, { serviceId: f.blind, qty: 1 }] },
        AT,
      );
      expect(mixed).toMatchObject({
        highCeilingCents: 4_500,
        porcelainCents: 24_000,
        urgentCents: 8_250,
        minimumTopUpCents: 0,
      });
      expect((await stored(saved.quoteId)).top_up).toBe(0);

      // B2B: 30 × R$ 5 = R$ 150.
      const b2b = await priceQuote(
        f.db,
        f.owner,
        { orderId: f.orderB2B, items: input.items, modifiers: none },
        AT,
      );
      expect(b2b).toMatchObject({
        itemsSubtotalCents: 15_000,
        minimumTopUpCents: 10_000,
        totalCents: 30_000,
      });

      // The owner raises the minimum: the unsent draft must be saved again before it goes out.
      await saveQuoteDraft(f.db, audit, f.owner, again, AT);
      await client.query("reset role");
      await client.query("insert into settings (key, value, effective_from) values ($1, $2, $3)", [
        WASHING_KEY,
        JSON.stringify({ minimumCents: 30_000 }),
        new Date(AT.getTime() + 1_000),
      ]);
      const later = new Date(AT.getTime() + 2_000);
      expect(await codeOf(assertDraftCurrent(f.db, saved.quoteId, later))).toBe("QUOTE_OUTDATED");
      expect((await stored(saved.quoteId)).total).toBe(30_000);
      expect((await priceQuote(f.db, f.owner, input, later)).minimumTopUpCents).toBe(7_500);

      await client.query(
        "insert into settings (key, value, version, effective_from) values ($1, $2, 2, $3)",
        [WASHING_KEY, JSON.stringify({ minimumCents: "250" }), new Date(AT.getTime() + 3_000)],
      );
      expect(await codeOf(priceQuote(f.db, f.owner, input, new Date(AT.getTime() + 4_000)))).toBe(
        "SETTINGS_INVALID",
      );
    }));

  it("works as the app's database role", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      await client.query("set local role casaprumo_app");
      const first = await saveQuoteDraft(
        f.db,
        recorder(),
        f.owner,
        { orderId: f.orderB2C, priceStep: "base", items: [{ serviceId: f.tv, qty: 1 }], modifiers: none },
        AT,
      );
      const changed = await saveQuoteDraft(
        f.db,
        recorder(),
        f.owner,
        {
          orderId: f.orderB2C,
          quoteId: first.quoteId,
          items: [{ serviceId: f.blind, qty: 1 }],
          modifiers: none,
        },
        AT,
      );
      expect(changed.totalCents).toBe(20_000);
    }));
});

describe("quote drafts saved from the screen (B-17a)", () => {
  const numberOf = async (client: pg.PoolClient, orderId: string) =>
    (await client.query("select number from orders where id = $1", [orderId])).rows[0].number as number;
  const outdatedOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof QuoteError) return { code: error.code, ...error.details };
      throw error;
    }
    return null;
  };

  it("keeps one draft per order with its message and follow-up choice; an unchanged save writes nothing", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const orderNumber = await numberOf(client, f.orderB2C);
      const input = {
        orderNumber,
        priceStep: "base" as const,
        items: [{ serviceId: f.tv, qty: 1, note: "sala" }],
        modifiers: none,
        clientMessage: "Olá! Segue o orçamento: R$ 430,00.",
        followUp: false,
      };
      const first = recorder();
      const created = await saveOrderQuoteDraft(f.db, first, f.owner, input, AT);
      expect(created).toMatchObject({ created: true, changed: true, totalCents: 43_000 });
      expect(first.events[0].diff).toMatchObject({ after: { messageEdited: true, followUp: false } });

      await client.query("update quotes set pdf_file_id = null where id = $1", [created.quoteId]);
      const again = recorder();
      const same = await saveOrderQuoteDraft(f.db, again, f.manager, input, AT);
      expect(same).toMatchObject({
        quoteId: created.quoteId,
        created: false,
        changed: false,
        totalCents: 43_000,
      });
      expect(again.events).toHaveLength(0);

      const edit = recorder();
      const changed = await saveOrderQuoteDraft(
        f.db,
        edit,
        f.owner,
        { ...input, items: [{ serviceId: f.tv, qty: 2, note: "sala" }], clientMessage: null },
        AT,
      );
      expect(changed).toMatchObject({ quoteId: created.quoteId, created: false, changed: true });
      expect(edit.events[0].diff).toMatchObject({
        before: { messageEdited: true, followUp: false },
        after: { messageEdited: false, followUp: false },
      });
      const { rows } = await client.query(
        "select count(*)::int as n, max(client_message) as message, bool_and(follow_up) as follow_up from quotes",
      );
      expect(rows[0]).toEqual({ n: 1, message: null, follow_up: false });
    }));

  it("starts a new draft after a sent quote and refuses unknown orders and people who may not quote", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const orderNumber = await numberOf(client, f.orderB2C);
      const input = {
        orderNumber,
        priceStep: "base" as const,
        items: [{ serviceId: f.tv, qty: 1 }],
        modifiers: none,
      };
      const sent = await saveOrderQuoteDraft(f.db, recorder(), f.owner, input, AT);
      await client.query("update quotes set sent_at = $1, valid_until = $2 where id = $3", [
        AT,
        new Date(AT.getTime() + 7 * DAY),
        sent.quoteId,
      ]);
      // The same draft again repeats the sent quote (B-17b); a change starts a new draft.
      const same = await saveOrderQuoteDraft(f.db, recorder(), f.owner, input, AT);
      expect(same).toMatchObject({ quoteId: sent.quoteId, changed: false, created: false });
      const next = await saveOrderQuoteDraft(f.db, recorder(), f.owner, { ...input, followUp: false }, AT);
      expect(next.created).toBe(true);
      expect(next.quoteId).not.toBe(sent.quoteId);
      expect(
        await codeOf(saveOrderQuoteDraft(f.db, recorder(), f.owner, { ...input, orderNumber: 999_999 }, AT)),
      ).toBe("ORDER_NOT_FOUND");
      expect(await codeOf(saveOrderQuoteDraft(f.db, recorder(), f.installer, input, AT))).toBe("FORBIDDEN");
      expect(
        await codeOf(
          saveOrderQuoteDraft(f.db, recorder(), f.owner, { ...input, clientMessage: "x".repeat(1001) }, AT),
        ),
      ).toBe("INVALID_INPUT");
    }));

  it("lets a draft reach the client only at today's prices", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const orderNumber = await numberOf(client, f.orderB2C);
      const draft = await saveOrderQuoteDraft(
        f.db,
        recorder(),
        f.owner,
        {
          orderNumber,
          priceStep: "plus20",
          items: [
            { serviceId: f.tv, qty: 1 },
            { serviceId: f.blind, qty: 2 },
          ],
          modifiers: { ...none, highCeiling: true },
        },
        AT,
      );
      await expect(assertDraftCurrent(f.db, draft.quoteId, AT)).resolves.toBeUndefined();

      // A price changes: the draft would cost something else today.
      await client.query("update services set base_price_cents = 40_000 where code = 'tv-test'");
      expect(await outdatedOf(assertDraftCurrent(f.db, draft.quoteId, AT))).toMatchObject({
        code: "QUOTE_OUTDATED",
        reason: "prices_changed",
        totalCents: draft.totalCents,
        currentTotalCents: draft.totalCents + 2_400 + 720,
      });
      await client.query("update services set base_price_cents = 38_000 where code = 'tv-test'");

      // The travel fee of the city changes.
      await client.query("update settings set value = $2 where key = $1", [
        TRAVEL_KEY,
        JSON.stringify({ "test-city": { feeCents: 6_000, costCents: 3_500 } }),
      ]);
      expect(await outdatedOf(assertDraftCurrent(f.db, draft.quoteId, AT))).toMatchObject({
        reason: "prices_changed",
        currentTotalCents: draft.totalCents + 1_000,
      });
      await client.query("update settings set value = $2 where key = $1", [
        TRAVEL_KEY,
        JSON.stringify({ "test-city": { feeCents: 5_000, costCents: 3_500 } }),
      ]);

      // The +20 test arm ended.
      await client.query("update price_steps set active_to = $1 where code = 'plus20'", [
        new Date(AT.getTime() - 1000),
      ]);
      expect(await outdatedOf(assertDraftCurrent(f.db, draft.quoteId, AT))).toMatchObject({
        reason: "price_step_ended",
        priceStep: "plus20",
      });
      await client.query("update price_steps set active_to = null where code = 'plus20'");

      // A service is no longer offered.
      await client.query("update services set active = false where code = 'blind-test'");
      expect(await outdatedOf(assertDraftCurrent(f.db, draft.quoteId, AT))).toMatchObject({
        reason: "service_not_offered",
      });
      await client.query("update services set active = true where code = 'blind-test'");

      // The +20 row ended and a new +20 row with the same multiplier took over.
      await client.query("update price_steps set active_to = $1 where code = 'plus20'", [
        new Date(AT.getTime() - 1000),
      ]);
      await client.query(
        "insert into price_steps (code, name, multiplier_bp, active_from) values ('plus20', 'plus20', 12000, $1)",
        [new Date(AT.getTime() - 1000)],
      );
      expect(await outdatedOf(assertDraftCurrent(f.db, draft.quoteId, AT))).toMatchObject({
        reason: "price_step_ended",
      });

      // The client became a shop (B2B): the draft's B2C step no longer applies.
      const b2bDraft = await saveOrderQuoteDraft(
        f.db,
        recorder(),
        f.owner,
        { orderNumber, priceStep: "base", items: [{ serviceId: f.tv, qty: 1 }], modifiers: none },
        AT,
      );
      await client.query(
        "update clients set channel = 'B2B' where id = (select client_id from orders where id = $1)",
        [f.orderB2C],
      );
      expect(await outdatedOf(assertDraftCurrent(f.db, b2bDraft.quoteId, AT))).toMatchObject({
        reason: "channel_changed",
      });
    }));

  it("commits nothing and journals nothing for an unchanged save made through the journal (B-17a)", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const orderNumber = await numberOf(client, f.orderB2C);
      const context = auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
        actorType: "user",
        actorId: f.owner,
        actorRole: "owner",
      });
      const input = {
        orderNumber,
        priceStep: "base" as const,
        items: [{ serviceId: f.tv, qty: 1 }],
        modifiers: none,
      };
      const journal = async () =>
        (await client.query("select count(*)::int as n from audit_events")).rows[0].n as number;
      const before = await journal();
      const first = await saveOrderQuoteDraftAudited(f.db, context, f.owner, input, AT);
      expect(first).toMatchObject({ created: true, changed: true });
      expect(await journal()).toBe(before + 1);
      const same = await saveOrderQuoteDraftAudited(f.db, context, f.owner, input, AT);
      expect(same).toMatchObject({ quoteId: first.quoteId, changed: false, totalCents: first.totalCents });
      expect(await journal()).toBe(before + 1);
    }));

  it("saves into the order's newest quote: an older unsent draft is left alone after a sent quote", () =>
    rolledBack(pool, async (client) => {
      const f = await fixture(client);
      const orderNumber = await numberOf(client, f.orderB2C);
      const input = {
        orderNumber,
        priceStep: "base" as const,
        items: [{ serviceId: f.tv, qty: 1 }],
        modifiers: none,
      };
      const stray = await saveOrderQuoteDraft(f.db, recorder(), f.owner, input, AT);
      // A newer quote that was sent (e.g. made another way), the stray draft still unsent.
      await client.query(
        `insert into quotes (order_id, price_step_id, modifiers, subtotal_cents, modifiers_cents, travel_fee_cents,
           total_cents, target_ok, created_at, sent_at, valid_until)
         select order_id, price_step_id, modifiers, subtotal_cents, modifiers_cents, travel_fee_cents, total_cents,
           target_ok, created_at + interval '1 minute', $2, $3 from quotes where id = $1`,
        [stray.quoteId, AT, new Date(AT.getTime() + 7 * DAY)],
      );
      const next = await saveOrderQuoteDraft(
        f.db,
        recorder(),
        f.owner,
        { ...input, items: [{ serviceId: f.tv, qty: 2 }] },
        AT,
      );
      expect(next.created).toBe(true);
      expect(next.quoteId).not.toBe(stray.quoteId);
    }));
});
