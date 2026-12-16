/**
 * The margin snapshot of a paid order and its nightly recompute (B-19b,
 * docs/BACKEND.md §4.5). The snapshot is taken when the order is paid (today
 * at the installer's Finish, `src/server/installer/service.ts`; the Pix
 * webhook adds a path with B-24) and recomputed by `margin_recalc` every
 * night while the order's month is open, so a late stock return or a
 * corrected pay model still reaches it. It is computed at the order's
 * `paid_at`: the pay models and `margin.rules` in force that day apply.
 *
 * It lives in `order_margins`, which only the owner and the server read
 * (migration 0020), never in `orders` (the manager reads that table).
 */
import { and, asc, eq, gte, isNull, or, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { MarginBreakdown } from "@/lib/margin-engine";
import { setRowScope, systemScope } from "@/server/access/rows";
import { withAudit } from "@/server/audit";
import type { AuditContext, AuditEventInput, AuditRecorder, DbExecutor } from "@/server/audit/types";
import { localDate } from "@/server/repositories/db/shared";
import { MarginError } from "./errors";
import { orderMargin } from "./inputs";

export type SnapshotReason = "close" | "nightly";

export type SnapshotOutcome =
  /** First snapshot of the order. */
  | "created"
  /** The recompute changed it. */
  | "updated"
  /** Same figures as stored: nothing written. */
  | "unchanged"
  /** Not paid (or gone), or nothing priced: no margin to keep. */
  | "skipped";

const orderLabel = (n: number) => `#${String(n).padStart(4, "0")}`;

/**
 * Takes or refreshes the snapshot of one order inside the caller's
 * transaction, which must read as the owner or the server (`orderMargin`
 * refuses anyone else). Writes one journal entry when it writes.
 */
export async function snapshotOrderMargin(
  tx: DbExecutor,
  audit: AuditRecorder,
  orderId: string,
  reason: SnapshotReason,
  now: Date,
): Promise<SnapshotOutcome> {
  // The order row is locked (the paying transaction holds it already): a nightly recompute and a
  // payment of the same order take their snapshot one after the other, never both inserting.
  const [order] = await tx
    .select({ number: schema.orders.number, status: schema.orders.status, paidAt: schema.orders.paidAt })
    .from(schema.orders)
    .where(and(eq(schema.orders.id, orderId), isNull(schema.orders.deletedAt)))
    .for("update");
  if (!order || order.status !== "paid" || !order.paidAt) return "skipped";
  const margin = await orderMargin(tx, orderId, order.paidAt);
  if (!margin) return "skipped";
  const { breakdown, revenueSource } = margin;

  const [stored] = await tx
    .select()
    .from(schema.orderMargins)
    .where(eq(schema.orderMargins.orderId, orderId))
    .for("update");
  const values = {
    revenueCents: breakdown.revenueCents,
    marginCents: breakdown.marginCents,
    marginBp: breakdown.marginBp,
    revenueSource,
    breakdown,
    reason,
    paidAt: order.paidAt,
    computedAt: now,
  };
  if (
    stored &&
    stored.revenueSource === revenueSource &&
    stored.paidAt.getTime() === order.paidAt.getTime() &&
    sameBreakdown(stored.breakdown, breakdown)
  )
    return "unchanged";

  if (stored)
    await tx.update(schema.orderMargins).set(values).where(eq(schema.orderMargins.orderId, orderId));
  else await tx.insert(schema.orderMargins).values({ orderId, ...values });

  const label = orderLabel(order.number);
  audit.record({
    section: "finance",
    action: stored ? "update" : "create",
    entityType: "order_margin",
    entityId: orderId,
    summaryRu: stored
      ? `Маржа заказа ${label} пересчитана`
      : reason === "close"
        ? `Маржа заказа ${label} зафиксирована при оплате`
        : `Маржа заказа ${label} посчитана ночным пересчётом`,
    diff: {
      before: stored ? { marginCents: stored.marginCents, marginBp: stored.marginBp } : null,
      after: { marginCents: breakdown.marginCents, marginBp: breakdown.marginBp, reason },
    },
  });
  return stored ? "updated" : "created";
}

/** The stored breakdown equals the new one, key by key (jsonb does not keep key order). */
function sameBreakdown(stored: unknown, next: MarginBreakdown): boolean {
  return canonical(stored) === canonical(next);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/**
 * The snapshot step of an order that has just been paid, inside the paying
 * transaction. It runs in a savepoint and never throws: a margin that cannot
 * be computed (a setting or pay model that does not parse) must not undo the
 * payment, so the error is logged and the nightly recompute takes it again.
 */
export async function snapshotOnClose(
  tx: DbExecutor,
  audit: AuditRecorder,
  orderId: string,
  now: Date,
): Promise<SnapshotOutcome | "failed"> {
  // The journal entry is kept back until the savepoint holds, so a rolled-back step leaves none.
  const entries: AuditEventInput[] = [];
  const held: AuditRecorder = { record: (entry) => void entries.push(entry) };
  try {
    const outcome = await tx.transaction((sp) => snapshotOrderMargin(sp, held, orderId, "close", now));
    for (const entry of entries) audit.record(entry);
    return outcome;
  } catch (error) {
    const label = errorLabel(error);
    console.error("[margin] snapshot on close failed, the nightly recompute takes it:", label);
    return "failed";
  }
}

/** A log label without the error's details. */
function errorLabel(error: unknown): string {
  if (error instanceof MarginError) return `${error.name} ${error.code}`;
  return error instanceof Error ? error.name : "unknown error";
}

/**
 * A recompute that wrote nothing: its transaction ends with no journal entry.
 * No constructor parameter property: the worker loads this file with Node's
 * type stripping, which refuses them.
 */
class NothingWritten extends Error {
  readonly outcome: "unchanged" | "skipped";

  constructor(outcome: "unchanged" | "skipped") {
    super("nothing written");
    this.name = "NothingWritten";
    this.outcome = outcome;
  }
}

/** The first day of the previous São Paulo month: the start of the open periods. */
export function openPeriodStart(now: Date): string {
  const [year, month] = localDate(now).split("-").map(Number);
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  return `${prevYear}-${String(prevMonth).padStart(2, "0")}-01`;
}

export interface RecomputeResult {
  checked: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  /** Orders whose margin could not be computed (logged, left as they were). */
  failed: number;
}

/**
 * `margin_recalc` (BACKEND §5): every paid order of the open periods (paid
 * from the first day of the previous São Paulo month on), and any paid order
 * that still has no snapshot (a close whose snapshot step failed). One
 * transaction per order, as the server, so one bad order never stops the rest.
 */
export async function recomputeOpenMargins(
  db: DbExecutor,
  context: AuditContext,
  now: Date = new Date(),
): Promise<RecomputeResult> {
  const from = openPeriodStart(now);
  const ids = await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    return tx
      .select({ id: schema.orders.id })
      .from(schema.orders)
      .leftJoin(schema.orderMargins, eq(schema.orderMargins.orderId, schema.orders.id))
      .where(
        and(
          eq(schema.orders.status, "paid"),
          isNull(schema.orders.deletedAt),
          or(
            gte(schema.orders.paidAt, sql`(${from}::date)::timestamp at time zone 'America/Sao_Paulo'`),
            isNull(schema.orderMargins.orderId),
          ),
        ),
      )
      .orderBy(asc(schema.orders.paidAt), asc(schema.orders.id));
  });
  const result: RecomputeResult = {
    checked: ids.length,
    created: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    failed: 0,
  };
  for (const { id } of ids) {
    try {
      const outcome = await withAudit(db, context, async (tx, audit) => {
        await setRowScope(tx, systemScope);
        const done = await snapshotOrderMargin(tx, audit, id, "nightly", now);
        // Nothing written means no journal entry, which withAudit refuses: end the transaction here.
        if (done === "unchanged" || done === "skipped") throw new NothingWritten(done);
        return done;
      });
      result[outcome] += 1;
    } catch (error) {
      if (error instanceof NothingWritten) {
        result[error.outcome] += 1;
        continue;
      }
      result.failed += 1;
      const label = errorLabel(error);
      console.error(`[margin] recompute of order ${id} failed:`, label);
    }
  }
  return result;
}
