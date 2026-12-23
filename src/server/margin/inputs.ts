/**
 * What the margin of one order is made of, read from PostgreSQL (B-19,
 * docs/BACKEND.md §4.5). The money itself is computed by the shared engine
 * (`src/lib/margin-engine.ts`): the quote screen recomputes it live from this
 * context while the owner edits, and the server computes the same thing from
 * the order's amount (`orderMargin`), which the snapshot on close and the
 * nightly recompute use (B-19b).
 *
 * The reader's row scope applies (B-11): only the owner gets a margin at all
 * (`canSeeMargin`), and the background job reads as the system.
 */
import { and, desc, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import { orderFuelCost, type FuelCost } from "@/lib/fuel";
import {
  marginInContext,
  type MarginBreakdown,
  type MarginContext,
  type MarginInstaller,
  type PayModelTerms,
} from "@/lib/margin-engine";
import type { DbExecutor } from "@/server/audit/types";
import { loadTravelByCity } from "@/server/quotes/rules";
import { localDate } from "@/server/repositories/db/shared";
import { loadFuelSettings } from "@/server/settings/fuel";
import { MarginError } from "./errors";
import { loadMarginRules } from "./rules";

export type OrderMarginContext = MarginContext;

const pctParams = z.object({ share_bp: z.int().min(1).max(10_000) });
const bonusParams = z.object({ bonus_per_order_cents: z.int().min(0) });

/** `pay_models.params` as the engine's terms; the table's check already holds, this guards the types. */
export function payModelTerms(type: string, params: unknown): PayModelTerms {
  if (type === "fixed") return { type: "fixed" };
  if (type === "pct_of_job") {
    const p = pctParams.safeParse(params);
    if (p.success) return { type: "pct_of_job", shareBp: p.data.share_bp };
  }
  if (type === "fixed_plus_bonus") {
    const p = bonusParams.safeParse(params);
    if (p.success) return { type: "fixed_plus_bonus", bonusPerOrderCents: p.data.bonus_per_order_cents };
  }
  throw new MarginError("PAY_MODEL_INVALID", `Pay model "${type}" has params that do not parse`, { type });
}

/** Installers on the order with the pay model in force on the São Paulo day of `at`. */
async function orderInstallers(db: DbExecutor, orderId: string, at: Date): Promise<MarginInstaller[]> {
  const people = await db
    .select({ userId: schema.orderInstallers.userId, shareBp: schema.orderInstallers.shareBp })
    .from(schema.orderInstallers)
    .where(eq(schema.orderInstallers.orderId, orderId))
    .orderBy(schema.orderInstallers.userId);
  if (people.length === 0) return [];
  const models = await db
    .select({
      userId: schema.payModels.userId,
      type: schema.payModels.type,
      params: schema.payModels.params,
    })
    .from(schema.payModels)
    .where(
      and(
        inArray(
          schema.payModels.userId,
          people.map((p) => p.userId),
        ),
        lte(schema.payModels.effectiveFrom, localDate(at)),
      ),
    )
    .orderBy(desc(schema.payModels.effectiveFrom));
  // Pay already accrued for the order counts with the model it was accrued with (B-47: a late accrual
  // by the owner uses the person's first model after the paid day), so margin and pay never disagree.
  const accrued = await db
    .select({
      userId: schema.payoutAccruals.userId,
      type: schema.payModels.type,
      params: schema.payModels.params,
    })
    .from(schema.payoutAccruals)
    .innerJoin(schema.payModels, eq(schema.payModels.id, schema.payoutAccruals.payModelId))
    .where(eq(schema.payoutAccruals.orderId, orderId));
  return people.map((p) => {
    // The newest row not after the day is the one in force (rows come newest first).
    const model = accrued.find((a) => a.userId === p.userId) ?? models.find((m) => m.userId === p.userId);
    return { orderShareBp: p.shareBp, terms: model ? payModelTerms(model.type, model.params) : null };
  });
}

/**
 * Stock the order's jobs used, net of what they returned, at each item's
 * cost: `job_use` rows are negative, `return` rows positive. Null when no
 * movement names one of the order's jobs.
 */
async function consumablesUsedCents(db: DbExecutor, orderId: string): Promise<number | null> {
  const [row] = await db
    .select({
      rows: sql<number>`count(*)::int`,
      cents: sql<string>`coalesce(sum(-${schema.stockMovements.qty}::bigint * ${schema.inventoryItems.costCents}), 0)::text`,
    })
    .from(schema.stockMovements)
    .innerJoin(schema.jobs, eq(schema.jobs.id, schema.stockMovements.jobId))
    .innerJoin(schema.inventoryItems, eq(schema.inventoryItems.id, schema.stockMovements.itemId))
    .where(
      and(
        eq(schema.jobs.orderId, orderId),
        isNull(schema.jobs.deletedAt),
        isNotNull(schema.stockMovements.jobId),
        inArray(schema.stockMovements.reason, ["job_use", "return"]),
      ),
    );
  if (!row || row.rows === 0) return null;
  // More returned than used is a recording slip, not a gain.
  return Math.max(0, Number(row.cents));
}

/**
 * The order's fuel by distance (B-49): its one-way distance, its installers'
 * cars and the litre prices of `travel.fuel` in force at `at`, so a later
 * litre price never changes the margin of an earlier moment.
 */
async function fuelOf(db: DbExecutor, orderId: string, oneWayM: number | null, at: Date): Promise<FuelCost> {
  const settings = await loadFuelSettings(db, at);
  const installers = await db
    .select({ userId: schema.orderInstallers.userId, orderShareBp: schema.orderInstallers.shareBp })
    .from(schema.orderInstallers)
    .where(eq(schema.orderInstallers.orderId, orderId));
  const [visits] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.orderId, orderId), isNull(schema.jobs.deletedAt)));
  return orderFuelCost({ settings, oneWayM, installers, visits: visits?.n ?? 0 });
}

/**
 * Only the owner and the server's own work (`system`, B-19b) read a margin. Row
 * security hides pay models from a manager, so a margin read under the
 * manager's scope would quietly fall back to the default share: refuse it
 * instead. No scope at all is a direct connection as the tables' owner
 * (scripts, tests), where row security does not apply.
 */
async function assertMarginReader(db: DbExecutor): Promise<void> {
  const { rows } = await db.execute<{ role: string | null }>(sql`select app_scope_role() as role`);
  const role = rows[0]?.role ?? null;
  if (role !== null && role !== "owner" && role !== "system")
    throw new MarginError("NOT_ALLOWED", "Only the owner reads a margin", { role });
}

/** The context of an order's margin at `at`; null when the order does not exist (or is not the reader's). */
export async function loadOrderMarginContext(
  db: DbExecutor,
  orderId: string,
  at: Date,
): Promise<OrderMarginContext | null> {
  await assertMarginReader(db);
  const [order] = await db
    .select({
      id: schema.orders.id,
      citySlug: schema.cities.slug,
      travelDistanceM: schema.orders.travelDistanceM,
    })
    .from(schema.orders)
    .innerJoin(schema.cities, eq(schema.cities.id, schema.orders.cityId))
    .where(and(eq(schema.orders.id, orderId), isNull(schema.orders.deletedAt)))
    .limit(1);
  if (!order) return null;
  const rules = await loadMarginRules(db, at);
  const travel = await loadTravelByCity(db, at);
  const fuel = await fuelOf(db, order.id, order.travelDistanceM, at);
  return {
    installers: await orderInstallers(db, order.id, at),
    consumablesActualCents: await consumablesUsedCents(db, order.id),
    // The fuel by distance when it can be priced (B-49); else the city's tariff, an estimate.
    // A city with no tariff is marked, not counted as a free road (B-19b).
    ...(fuel.kind === "distance"
      ? { travelCostCents: fuel.cents, travelSource: "distance" as const }
      : { travelCostCents: travel[order.citySlug]?.costCents ?? null, travelSource: "city_tariff" as const }),
    fuel,
    adCostCents: null,
    rules,
  };
}

/**
 * The quote the order's amount comes from: the newest sent one, else the
 * newest draft. Its consumables estimate is Σ qty × `services.consumables_est_cents`.
 */
async function quoteBasis(
  db: DbExecutor,
  orderId: string,
): Promise<{ totalCents: number; consumablesEstCents: number } | null> {
  const [quote] = await db
    .select({ id: schema.quotes.id, totalCents: schema.quotes.totalCents })
    .from(schema.quotes)
    .where(and(eq(schema.quotes.orderId, orderId), isNull(schema.quotes.deletedAt)))
    .orderBy(
      sql`${schema.quotes.sentAt} is null`,
      desc(schema.quotes.sentAt),
      desc(schema.quotes.createdAt),
      desc(schema.quotes.id),
    )
    .limit(1);
  if (!quote) return null;
  const [estimate] = await db
    .select({
      cents: sql<string>`coalesce(sum(${schema.quoteItems.qty}::bigint * ${schema.services.consumablesEstCents}), 0)::text`,
    })
    .from(schema.quoteItems)
    .innerJoin(schema.services, eq(schema.services.id, schema.quoteItems.serviceId))
    .where(eq(schema.quoteItems.quoteId, quote.id));
  return { totalCents: quote.totalCents, consumablesEstCents: Number(estimate?.cents ?? 0) };
}

export interface OrderMargin {
  breakdown: MarginBreakdown;
  /** Where the revenue came from: the order's final amount or its quote's total. */
  revenueSource: "final_amount" | "quote";
}

/**
 * The margin of an order at `at`: revenue = `final_amount_cents`, else the
 * total of its quote; null when the order has neither (nothing priced yet)
 * or does not exist.
 */
export async function orderMargin(db: DbExecutor, orderId: string, at: Date): Promise<OrderMargin | null> {
  await assertMarginReader(db);
  const [order] = await db
    .select({ finalAmountCents: schema.orders.finalAmountCents })
    .from(schema.orders)
    .where(and(eq(schema.orders.id, orderId), isNull(schema.orders.deletedAt)))
    .limit(1);
  if (!order) return null;
  const basis = await quoteBasis(db, orderId);
  const revenueCents = order.finalAmountCents ?? basis?.totalCents ?? null;
  if (revenueCents === null) return null;
  const context = await loadOrderMarginContext(db, orderId, at);
  if (!context) return null;
  return {
    breakdown: marginInContext(context, revenueCents, basis?.consumablesEstCents ?? 0),
    revenueSource: order.finalAmountCents !== null ? "final_amount" : "quote",
  };
}
