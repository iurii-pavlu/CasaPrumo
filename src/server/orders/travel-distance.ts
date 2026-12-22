/**
 * The order's distance for the fuel by distance (B-49, docs/BACKEND.md §4.5):
 * the owner or a manager enters, on the order, how far the client is from
 * where the fuel settings measure (Blumenau city hall), one way, as Google
 * Maps shows it. The margin counts the round trip. The client's travel fee is
 * not touched: it stays the city's fee of the quote.
 *
 * One transaction inside the caller's `withAudit`: the person is checked again
 * (an active owner or manager), the write runs under that person's row scope
 * (row security lets the owner and a manager write orders), the order row is
 * locked, and the journal says «было → стало». A save that changes nothing
 * writes nothing.
 *
 * The distance is not versioned, and the nightly margin recompute reads it
 * again for paid orders (BACKEND §4.5). So once the order is paid only the
 * owner may change it: a manager's save on a paid order is refused
 * (`PAID_OWNER_ONLY`), and the owner's change shows in the margin at the next
 * recompute and in the journal.
 */
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { Role } from "@/demo/types";
import { FUEL_LIMITS } from "@/lib/fuel";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { orderNumber } from "@/server/repositories/db/shared";

export type TravelDistanceErrorCode = "FORBIDDEN" | "NOT_FOUND" | "INVALID" | "UNCHANGED" | "PAID_OWNER_ONLY";

export class TravelDistanceError extends Error {
  readonly code: TravelDistanceErrorCode;

  constructor(code: TravelDistanceErrorCode, message: string) {
    super(message);
    this.name = "TravelDistanceError";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** «12,4 км», or «—» when not entered. */
export function distanceRu(metres: number | null): string {
  if (metres === null) return "—";
  return `${(metres / 1000).toFixed(1).replace(".", ",")} км`;
}

/** Order number «#0142» or «0142» → 142; null when it is not one. */
function numberOf(label: string): number | null {
  const m = /^#?(\d{1,9})$/.exec(label.trim());
  return m ? Number(m[1]) : null;
}

/**
 * Saves the one-way distance of order `label` in metres (null clears it).
 * Returns the stored value.
 */
export async function saveTravelDistance(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  label: string,
  metres: number | null,
): Promise<number | null> {
  if (!UUID.test(actorId)) throw new TravelDistanceError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || (actor.role !== "owner" && actor.role !== "manager"))
    throw new TravelDistanceError("FORBIDDEN", "Only an active owner or manager enters the distance");
  if (metres !== null && (!Number.isInteger(metres) || metres < 0 || metres > FUEL_LIMITS.maxDistanceM))
    throw new TravelDistanceError("INVALID", "The distance is outside its limits");
  await setRowScope(tx, rowScopeOf({ role: actor.role as Role, personId: actorId }));

  const number = numberOf(label);
  const [order] =
    number === null
      ? []
      : await tx
          .select({
            id: schema.orders.id,
            number: schema.orders.number,
            metres: schema.orders.travelDistanceM,
            paidAt: schema.orders.paidAt,
          })
          .from(schema.orders)
          .where(and(eq(schema.orders.number, number), isNull(schema.orders.deletedAt)))
          .for("update");
  if (!order) throw new TravelDistanceError("NOT_FOUND", "No such order");
  if (order.paidAt !== null && actor.role !== "owner")
    throw new TravelDistanceError("PAID_OWNER_ONLY", "Only the owner changes the distance of a paid order");
  if (order.metres === metres) throw new TravelDistanceError("UNCHANGED", "Nothing changed");

  await tx.update(schema.orders).set({ travelDistanceM: metres }).where(eq(schema.orders.id, order.id));
  audit.record({
    section: "orders",
    action: "update",
    entityType: "order",
    entityId: order.id,
    summaryRu: `Заказ ${orderNumber(order.number)}: расстояние до клиента (в одну сторону) ${distanceRu(order.metres)} → ${distanceRu(metres)}`,
    diff: { before: { travelDistanceM: order.metres }, after: { travelDistanceM: metres } },
  });
  return metres;
}
