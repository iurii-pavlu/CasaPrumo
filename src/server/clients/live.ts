/**
 * An erased client (LGPD, C-30) keeps an empty row, so the closed orders stay
 * in the books. Nothing new is written about the person: the services that add
 * to an order ask here first, after they locked the order (the erasure locks a
 * client's orders too, so one of the two waits and then sees the other's result).
 */
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { DbExecutor } from "@/server/audit/types";

/** Whether order `orderId` still has its client. A statement of its own, so it reads what is committed now. */
export async function orderHasClient(tx: DbExecutor, orderId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: schema.clients.id })
    .from(schema.clients)
    .innerJoin(schema.orders, eq(schema.orders.clientId, schema.clients.id))
    .where(and(eq(schema.orders.id, orderId), isNull(schema.clients.deletedAt)));
  return row !== undefined;
}
