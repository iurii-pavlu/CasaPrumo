/**
 * The Pix QR codes of erased clients (LGPD, C-30b): an order goes to «Потерян» without touching its
 * QR, so the code can stay payable for a while. Once the client is erased nobody could be called
 * about such a payment, so the code is withdrawn at the bank, the way every other one is
 * (`closeActiveCharge`): right after the erasure, and every hour by the job `client_files_erase`.
 *
 * Never part of the erasure's transaction, and never a reason to refuse it: the bank may not
 * answer. A code the bank says was paid stays as it is; the payment is booked as any other, without
 * the payer's name, and waits in «Pix без заказа» (`booking.ts`).
 */
import { and, asc, eq, isNotNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import { closeActiveCharge, ManualPaymentError } from "@/server/payments/close-charge";
import type { PixProvider } from "@/server/payments/types";
import { orderNumber } from "@/server/repositories/db/shared";

export interface ClosedCharges {
  /** QR codes withdrawn by this run. */
  closed: number;
  /** Codes the bank did not confirm as withdrawn, or says were paid: looked at again next hour. */
  left: number;
}

/** Another run was faster: nothing to write. */
class AlreadyClosed extends Error {}

/** Withdraws the active QR codes of every erased client, or of `clientId` only. */
export async function closeErasedCharges(
  db: DbExecutor,
  provider: () => PixProvider,
  context: AuditContext,
  clientId?: string,
  now: () => Date = () => new Date(),
): Promise<ClosedCharges> {
  const orders = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({ id: schema.orders.id, number: schema.orders.number })
      .from(schema.pixCharges)
      .innerJoin(schema.orders, eq(schema.orders.id, schema.pixCharges.orderId))
      .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
      .where(
        and(
          eq(schema.pixCharges.status, "active"),
          isNotNull(schema.clients.deletedAt),
          clientId === undefined ? undefined : eq(schema.clients.id, clientId),
        ),
      )
      .orderBy(asc(schema.orders.number)),
  );
  const result: ClosedCharges = { closed: 0, left: 0 };
  for (const order of orders) {
    try {
      await withAudit(db, context, async (tx, audit) => {
        await setRowScope(tx, systemScope);
        // The order first, then its charge: the order every other write takes them in.
        await tx
          .select({ id: schema.orders.id })
          .from(schema.orders)
          .where(eq(schema.orders.id, order.id))
          .for("update");
        const txid = await closeActiveCharge(
          tx,
          audit,
          provider(),
          order,
          now(),
          "данные клиента удалены по его запросу (LGPD)",
        );
        if (txid === null) throw new AlreadyClosed();
      });
      result.closed += 1;
    } catch (error) {
      if (error instanceof AlreadyClosed) continue;
      result.left += 1;
      const why = error instanceof ManualPaymentError ? error.code : (error as Error).name;
      console.warn(`[lgpd] Pix QR of order ${orderNumber(order.number)} not withdrawn yet: ${why}`);
    }
  }
  return result;
}
