import { drizzle } from "drizzle-orm/node-postgres";
import { desc, eq, sql, TransactionRollbackError } from "drizzle-orm";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { defaultFuelPolicy, type FuelSettings } from "@/lib/fuel";
import { setRowScope, systemScope } from "@/server/access/rows";
import { auditContextFromRequest, withAudit, type DbExecutor } from "@/server/audit";
import { loadOrderMarginContext, orderMargin } from "@/server/margin";
import { saveTravelDistance, TravelDistanceError } from "@/server/orders/travel-distance";
import { TRAVEL_KEY } from "@/server/quotes";
import { loadOrdersData } from "@/server/repositories/db/orders";
import {
  DEFAULT_FUEL_ORIGIN,
  FUEL_KEY,
  FuelSettingsError,
  loadFuelSettings,
  loadFuelSettingsData,
  saveFuelSettings,
} from "@/server/settings/fuel";
import { databaseUrl } from "../db/helpers";

// B-49 on a real PostgreSQL: the fuel by distance in the order's margin, the
// owner's fuel settings (versioned, journalled) and the order's distance.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

/** `fn` in a transaction that empties the tables but the journal first and is always rolled back. */
async function rolledBack(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

const AT = new Date("2026-12-15T15:00:00Z");

async function fixture(tx: DbExecutor) {
  const query = async (text: string, params: unknown[] = []) => {
    // $1… placeholders as drizzle parameters.
    const parts = text.split(/\$(\d+)/);
    const chunks = parts.map((p, i) => (i % 2 === 0 ? sql.raw(p) : sql`${params[Number(p) - 1]}`));
    return (await tx.execute(sql.join(chunks, sql.raw("")))).rows as Record<string, unknown>[];
  };
  const one = async (text: string, params: unknown[] = []) => (await query(text, params))[0]!.id as string;
  const user = (name: string, role: string) =>
    one("insert into users (name, email, role, status) values ($1, $2, $3, 'active') returning id", [
      name,
      `${name.toLowerCase().replace(/\W/g, "")}@fuel.example`,
      role,
    ]);
  const owner = await user("Dono Teste", "owner");
  const manager = await user("Gerente Teste", "manager");
  const ana = await user("Ana Teste", "installer");
  const bruno = await user("Bruno Teste", "installer");
  const city = await one(
    "insert into cities (code, slug, name) values ('TST', 'test-city', 'Test') returning id",
  );
  const clientId = await one(
    "insert into clients (name, phone_e164, city_id) values ('Cliente', '+5547900000001', $1) returning id",
    [city],
  );
  const orderRow = (
    await query(
      "insert into orders (client_id, city_id, title, final_amount_cents) values ($1, $2, 'Teste', 100000) returning id, number",
      [clientId, city],
    )
  )[0] as { id: string; number: number };
  await query(
    "insert into order_installers (order_id, user_id, share_bp) values ($1, $2, 6000), ($1, $3, 4000)",
    [orderRow.id, ana, bruno],
  );
  await query("insert into jobs (order_id, installer_id) values ($1, $2), ($1, $2)", [orderRow.id, ana]);
  await query("insert into settings (key, value, effective_from) values ($1, $2, '2026-01-01')", [
    TRAVEL_KEY,
    JSON.stringify({ "test-city": { feeCents: 5_000, costCents: 3_500 } }),
  ]);
  return { owner, manager, ana, bruno, order: orderRow.id, label: `#${orderRow.number}` };
}

const fuel = (ana: string, bruno: string): FuelSettings => ({
  origin: "Prefeitura de Blumenau",
  litreCents: { gasolina_comum: 579, etanol: 419 },
  vehicles: [
    { id: "strada", name: "Fiat Strada", fuel: "gasolina_comum", kmPerLitreX10: 100, userId: ana },
    { id: "gol", name: "VW Gol", fuel: "etanol", kmPerLitreX10: 80, userId: bruno },
  ],
  policy: { ...defaultFuelPolicy },
});

const ctx = (actorId: string, role: "owner" | "manager" | "installer") =>
  auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
    actorType: "user",
    actorId,
    actorRole: role,
  });

const saveFuel = (tx: DbExecutor, actorId: string, next: FuelSettings, at: Date) =>
  withAudit(tx, ctx(actorId, "owner"), (inner, audit) => saveFuelSettings(inner, audit, actorId, next, at));

const saveDistance = (
  tx: DbExecutor,
  actorId: string,
  role: "owner" | "manager" | "installer",
  label: string,
  metres: number | null,
) =>
  withAudit(tx, ctx(actorId, role), (inner, audit) =>
    saveTravelDistance(inner, audit, actorId, label, metres),
  );

async function lastEntry(tx: DbExecutor) {
  const [row] = await tx.select().from(schema.auditEvents).orderBy(desc(schema.auditEvents.seq)).limit(1);
  return row!;
}

describe("fuel by distance (B-49)", () => {
  it("keeps the city tariff, marked, until the fuel can be priced by distance", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      let context = await loadOrderMarginContext(tx, f.order, AT);
      expect(context).toMatchObject({
        travelCostCents: 3_500,
        travelSource: "city_tariff",
        fuel: { kind: "none", reason: "no_settings" },
      });
      await saveFuel(tx, f.owner, fuel(f.ana, f.bruno), new Date("2026-12-01T00:00:00Z"));
      context = await loadOrderMarginContext(tx, f.order, AT);
      expect(context?.fuel).toEqual({ kind: "none", reason: "no_distance" });
      expect((await orderMargin(tx, f.order, AT))?.breakdown.sources.travel).toBe("city_tariff");
    }));

  it("prices one round trip in the lead installer's car, at the litre price of the moment", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      await saveFuel(tx, f.owner, fuel(f.ana, f.bruno), new Date("2026-12-01T00:00:00Z"));
      await saveDistance(tx, f.manager, "manager", f.label, 70_000);
      // The save ran under the manager's row scope; the margin is read as the server's.
      await setRowScope(tx, systemScope);
      const result = await orderMargin(tx, f.order, AT);
      // Ana has the larger share: her Strada, 140 km ÷ 10 km/l × R$ 5,79 = R$ 81,06, once (two visits).
      expect(result?.breakdown.travelCostCents).toBe(8_106);
      expect(result?.breakdown.sources.travel).toBe("distance");

      // A new litre price from the 20th leaves the 15th as it was and applies after.
      const later = fuel(f.ana, f.bruno);
      later.litreCents.gasolina_comum = 650;
      await saveFuel(tx, f.owner, later, new Date("2026-12-20T00:00:00Z"));
      expect((await orderMargin(tx, f.order, AT))?.breakdown.travelCostCents).toBe(8_106);
      expect(
        (await orderMargin(tx, f.order, new Date("2026-12-21T12:00:00Z")))?.breakdown.travelCostCents,
      ).toBe(9_100);
    }));

  it("falls back to the city tariff when the lead installer has no car", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const settings = fuel(f.ana, f.bruno);
      settings.vehicles = settings.vehicles.filter((v) => v.userId !== f.ana);
      await saveFuel(tx, f.owner, settings, new Date("2026-12-01T00:00:00Z"));
      await saveDistance(tx, f.owner, "owner", f.label, 70_000);
      const context = await loadOrderMarginContext(tx, f.order, AT);
      expect(context).toMatchObject({
        travelCostCents: 3_500,
        travelSource: "city_tariff",
        fuel: { kind: "none", reason: "no_vehicle" },
      });
    }));

  it("saves the fuel settings as the owner only, versioned and journalled", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      const first = new Date("2026-12-01T00:00:00Z");
      await saveFuel(tx, f.owner, fuel(f.ana, f.bruno), first);
      expect((await lastEntry(tx)).summaryRu).toContain("машина «Fiat Strada» добавлена");

      const next = fuel(f.ana, f.bruno);
      next.litreCents.gasolina_comum = 599;
      next.vehicles[0]!.kmPerLitreX10 = 110;
      await saveFuel(tx, f.owner, next, new Date("2026-12-02T00:00:00Z"));
      expect((await lastEntry(tx)).summaryRu).toBe(
        "Топливо и машины: литр gasolina comum: R$ 5,79 → R$ 5,99; машина «Fiat Strada»: расход 10,0 км/л → 11,0 км/л",
      );
      const rows = await tx.select().from(schema.settings).where(eq(schema.settings.key, FUEL_KEY));
      expect(rows.map((r) => r.version).sort()).toEqual([1, 2]);
      expect((await loadFuelSettings(tx, first))?.litreCents.gasolina_comum).toBe(579);

      await expect(saveFuel(tx, f.owner, next, new Date("2026-12-03T00:00:00Z"))).rejects.toMatchObject({
        code: "UNCHANGED",
      });
      await expect(saveFuel(tx, f.manager, next, new Date())).rejects.toBeInstanceOf(FuelSettingsError);
      // A car only goes to an active installer.
      const wrong = fuel(f.ana, f.bruno);
      wrong.vehicles[1]!.userId = f.manager;
      await expect(saveFuel(tx, f.owner, wrong, new Date())).rejects.toMatchObject({ code: "INVALID" });
      // Two cars for one installer, a litre price of 0.
      const twice = fuel(f.ana, f.ana);
      await expect(saveFuel(tx, f.owner, twice, new Date())).rejects.toMatchObject({ code: "INVALID" });
      const free = fuel(f.ana, f.bruno);
      free.litreCents.etanol = 0;
      await expect(saveFuel(tx, f.owner, free, new Date())).rejects.toMatchObject({ code: "INVALID" });
    }));

  it("saves the order's distance for the owner and a manager, journalled", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      expect(await saveDistance(tx, f.manager, "manager", f.label, 12_400)).toBe(12_400);
      expect((await lastEntry(tx)).summaryRu).toMatch(
        /^Заказ #\d+: расстояние до клиента \(в одну сторону\) — → 12,4 км$/,
      );
      await expect(saveDistance(tx, f.manager, "manager", f.label, 12_400)).rejects.toMatchObject({
        code: "UNCHANGED",
      });
      expect(await saveDistance(tx, f.owner, "owner", f.label, null)).toBeNull();
      await expect(saveDistance(tx, f.ana, "installer", f.label, 1_000)).rejects.toBeInstanceOf(
        TravelDistanceError,
      );
      await expect(saveDistance(tx, f.owner, "owner", f.label, 2_000_001)).rejects.toMatchObject({
        code: "INVALID",
      });
      await expect(saveDistance(tx, f.owner, "owner", "#999999", 1_000)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    }));

  it("gives the screens the fuel settings, the installers and each order's distance (B-49b)", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      let data = await loadFuelSettingsData(tx, AT);
      expect(data.saved).toBe(false);
      expect(data.settings.litreCents).toEqual({ gasolina_comum: 579 });
      expect(data.installers.map((p) => p.name)).toEqual(["Ana Teste", "Bruno Teste"]);
      await saveFuel(tx, f.owner, fuel(f.ana, f.bruno), new Date("2026-12-01T00:00:00Z"));
      data = await loadFuelSettingsData(tx, AT);
      expect(data.saved).toBe(true);
      expect(data.settings.vehicles).toHaveLength(2);

      await saveDistance(tx, f.owner, "owner", f.label, 12_400);
      const orders = await loadOrdersData(tx);
      expect(orders.travel?.origin).toBe("Prefeitura de Blumenau");
      expect(orders.travel?.orders[`#${f.label.slice(1).padStart(4, "0")}`]?.metres).toBe(12_400);
      await tx.delete(schema.settings).where(eq(schema.settings.key, FUEL_KEY));
      expect((await loadOrdersData(tx)).travel?.origin).toBe(DEFAULT_FUEL_ORIGIN);
    }));

  it("lets only the owner change the distance once the order is paid", () =>
    rolledBack(async (tx) => {
      const f = await fixture(tx);
      expect(await saveDistance(tx, f.manager, "manager", f.label, 12_400)).toBe(12_400);
      await setRowScope(tx, systemScope);
      await tx.update(schema.orders).set({ status: "paid", paidAt: AT }).where(eq(schema.orders.id, f.order));
      await expect(saveDistance(tx, f.manager, "manager", f.label, 70_000)).rejects.toMatchObject({
        code: "PAID_OWNER_ONLY",
      });
      await setRowScope(tx, systemScope);
      const [kept] = await tx
        .select({ metres: schema.orders.travelDistanceM })
        .from(schema.orders)
        .where(eq(schema.orders.id, f.order));
      expect(kept!.metres).toBe(12_400);
      expect(await saveDistance(tx, f.owner, "owner", f.label, 70_000)).toBe(70_000);
      expect((await lastEntry(tx)).summaryRu).toMatch(/12,4 км → 70,0 км$/);
    }));
});
