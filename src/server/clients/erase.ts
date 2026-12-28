/**
 * Erasing a client's personal data at their request (C-30, LGPD art. 18 VI;
 * docs/LGPD.md, docs/adr/0016-client-erasure.md): the owner's «Удалить по
 * запросу» in the client panel.
 *
 * The erasure itself is one update, `clients.deleted_at`: the database empties
 * the client's row and every linked row in the same transaction (migration
 * 0054, triggers `clients_erase_row` and `clients_erase_linked`), so nothing
 * here, or in a later way of erasing, can forget a place. This service decides
 * whether it may happen:
 *
 * - The person is checked again: an active owner. The database refuses anyone
 *   else too.
 * - Every order of the client is closed (`paid` or `lost`) and every case is
 *   resolved: an open order still needs the address, the phone and the
 *   measurements (`OPEN_ORDERS`, `OPEN_CASES`).
 * - A closed order whose money does not match is shown, and erased only when the
 *   owner says it is settled (`MONEY`): the sums stay, but nobody could be
 *   called about them afterwards. That is: received ≠ agreed on a paid order,
 *   money on a lost one, a bank refund without the owner's decision or one that
 *   does not fit its Pix (`payment_refund_clashes`), a Pix on the client's QR
 *   code that still waits in «Pix без заказа».
 * - The owner typed the client's name (`NAME`).
 *
 * The client's orders are locked first, by id, then the client: the order every
 * other write takes them in. After that no order of the client can be added,
 * reopened or paid until the end of the transaction.
 *
 * The messages and the photos of the visits are not lost with the rows: they go
 * into a closed archive for five years, for a claim (C-30c, `archive.ts`). The
 * messages are written there last, just before the commit, and without a place
 * for them nothing is erased (`ARCHIVE`).
 *
 * Inside the caller's `withAudit`. The journal keeps who, when and the counts,
 * never the name. The files are outside the database: `eraseClientFiles`
 * moves or removes them after the commit (`erase-files.ts`).
 */
import { and, asc, count, eq, inArray, isNull, ne } from "drizzle-orm";
import * as schema from "@/db/schema";
import { nameConfirmed, type ErasurePreview } from "@/features/orders/erasure";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { archiveUntil } from "@/server/backups/erasure-list";
import { receivedByOrder } from "@/server/payments/received";
import { orderNumber } from "@/server/repositories/db/shared";
import { addArchiveRow, gatherArchive, visitPhotos } from "./archive";
import { writeRecord, type ArchiveStore } from "./archive-store";

export type ClientErasureErrorCode =
  "FORBIDDEN" | "NOT_FOUND" | "NAME" | "OPEN_ORDERS" | "OPEN_CASES" | "MONEY" | "ARCHIVE";

/** The client is not erased; nothing was written. */
export class ClientErasureError extends Error {
  readonly code: ClientErasureErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: ClientErasureErrorCode, message: string) {
    super(message);
    this.name = "ClientErasureError";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Orders with nothing left to do: only these may lose their client. */
const CLOSED: readonly string[] = ["paid", "lost"];

/** The active owner, with their row scope set on `tx`. */
async function assertOwner(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new ClientErasureError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new ClientErasureError("FORBIDDEN", "Only the active owner erases a client");
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
}

const rowsOf = async (query: PromiseLike<{ n: number }[]>) => (await query)[0]?.n ?? 0;

/** What there is about the client, and what stands in the way. Null when there is no such client. */
async function inspect(tx: DbExecutor, clientId: string, now: Date): Promise<ErasurePreview | null> {
  const [client] = await tx
    .select({ name: schema.clients.name })
    .from(schema.clients)
    .where(and(eq(schema.clients.id, clientId), isNull(schema.clients.deletedAt)));
  if (!client) return null;
  // Soft-deleted orders are the client's too, but nobody waits for them.
  const orders = await tx
    .select({
      id: schema.orders.id,
      number: schema.orders.number,
      status: schema.orders.status,
      finalAmountCents: schema.orders.finalAmountCents,
      deletedAt: schema.orders.deletedAt,
    })
    .from(schema.orders)
    .where(eq(schema.orders.clientId, clientId))
    .orderBy(asc(schema.orders.number));
  const ids = orders.map((o) => o.id);
  const live = orders.filter((o) => o.deletedAt === null);

  const openCases = ids.length
    ? await tx
        .selectDistinct({ orderId: schema.cases.orderId })
        .from(schema.cases)
        .where(
          and(
            inArray(schema.cases.orderId, ids),
            ne(schema.cases.status, "resolved"),
            isNull(schema.cases.deletedAt),
          ),
        )
    : [];
  const undecided = ids.length
    ? await tx
        .selectDistinct({ orderId: schema.paymentRefunds.orderId })
        .from(schema.paymentRefunds)
        .where(
          and(
            inArray(schema.paymentRefunds.orderId, ids),
            isNull(schema.paymentRefunds.orderAction),
            isNull(schema.paymentRefunds.reversedAt),
          ),
        )
    : [];
  // A refund the bank reports that does not fit its Pix: nobody knows yet what went back.
  const clashes = ids.length
    ? await tx
        .selectDistinct({ orderId: schema.payments.orderId })
        .from(schema.paymentRefundClashes)
        .innerJoin(schema.payments, eq(schema.payments.id, schema.paymentRefundClashes.paymentId))
        .where(and(inArray(schema.payments.orderId, ids), isNull(schema.paymentRefundClashes.resolvedAt)))
    : [];
  // Money on one of the client's QR codes that still waits in «Pix без заказа».
  const inbox = ids.length
    ? await tx
        .selectDistinct({ orderId: schema.pixCharges.orderId })
        .from(schema.unmatchedPayments)
        .innerJoin(schema.payments, eq(schema.payments.id, schema.unmatchedPayments.paymentId))
        .innerJoin(schema.pixCharges, eq(schema.pixCharges.txid, schema.payments.txid))
        .where(and(inArray(schema.pixCharges.orderId, ids), isNull(schema.unmatchedPayments.resolvedAt)))
    : [];
  const received = await receivedByOrder(tx, ids);
  const waits = new Set([...undecided, ...clashes, ...inbox].map((r) => r.orderId));
  const inCase = new Set(openCases.map((c) => c.orderId));
  const label = (o: { number: number }) => orderNumber(o.number);

  const none = ids.length === 0;
  const counts = {
    quotes: none
      ? 0
      : await rowsOf(
          tx.select({ n: count() }).from(schema.quotes).where(inArray(schema.quotes.orderId, ids)),
        ),
    photos: none ? 0 : (await visitPhotos(tx, ids)).length,
    measurements: none
      ? 0
      : await rowsOf(
          tx
            .select({ n: count() })
            .from(schema.measurementSets)
            .where(inArray(schema.measurementSets.orderId, ids)),
        ),
    messages: await rowsOf(
      tx.select({ n: count() }).from(schema.messageQueue).where(eq(schema.messageQueue.clientId, clientId)),
    ),
    cases: none
      ? 0
      : await rowsOf(tx.select({ n: count() }).from(schema.cases).where(inArray(schema.cases.orderId, ids))),
  };
  return {
    name: client.name,
    orders: live.map(label),
    counts,
    archiveUntil: counts.photos + counts.messages > 0 ? archiveUntil(now).toISOString() : null,
    openOrders: live.filter((o) => !CLOSED.includes(o.status)).map(label),
    openCases: orders.filter((o) => inCase.has(o.id)).map(label),
    moneyOrders: orders
      .filter((o) => {
        if (waits.has(o.id)) return true;
        const cents = received.get(o.id) ?? 0;
        return o.status === "paid" ? cents !== (o.finalAmountCents ?? 0) : o.status === "lost" && cents !== 0;
      })
      .map(label),
  };
}

/** What the dialog shows before the owner decides. Call it in a transaction (the row scope is local to it). */
export async function previewClientErasure(
  tx: DbExecutor,
  actorId: string,
  clientId: string,
  now: Date = new Date(),
): Promise<ErasurePreview> {
  await assertOwner(tx, actorId);
  const found = UUID.test(clientId) ? await inspect(tx, clientId, now) : null;
  if (!found) throw new ClientErasureError("NOT_FOUND", "No such client");
  return found;
}

export interface ClientErasureRequest {
  clientId: string;
  /** The client's name as the owner typed it. */
  typedName: string;
  /** The owner says the money of the orders shown is settled. */
  moneySettled: boolean;
}

/**
 * Erases the client for good, inside the caller's `withAudit` transaction. `archive`: where the
 * messages and the photos are kept; null refuses a client who has any.
 */
export async function eraseClient(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: ClientErasureRequest,
  archive: ArchiveStore | null,
  now: Date = new Date(),
): Promise<void> {
  await assertOwner(tx, actorId);
  const { clientId } = request;
  if (!UUID.test(clientId)) throw new ClientErasureError("NOT_FOUND", "No such client");
  await tx
    .select({ id: schema.orders.id })
    .from(schema.orders)
    .where(eq(schema.orders.clientId, clientId))
    .orderBy(asc(schema.orders.id))
    .for("update");
  await tx
    .select({ id: schema.clients.id })
    .from(schema.clients)
    .where(eq(schema.clients.id, clientId))
    .for("update");
  // Read after both locks: an order added meanwhile is open, so it stops the erasure.
  const found = await inspect(tx, clientId, now);
  if (!found) throw new ClientErasureError("NOT_FOUND", "No such client");
  if (found.openOrders.length > 0)
    throw new ClientErasureError("OPEN_ORDERS", `Open orders: ${found.openOrders.join(", ")}`);
  if (found.openCases.length > 0)
    throw new ClientErasureError("OPEN_CASES", `Open cases of orders: ${found.openCases.join(", ")}`);
  if (found.moneyOrders.length > 0 && !request.moneySettled)
    throw new ClientErasureError("MONEY", `The money does not match: ${found.moneyOrders.join(", ")}`);
  if (!nameConfirmed(found.name, request.typedName))
    throw new ClientErasureError("NAME", "The typed name is not the client's");

  const kept = await gatherArchive(tx, clientId, now);
  if (kept && !archive) throw new ClientErasureError("ARCHIVE", "Nowhere to keep the photos and messages");

  await tx
    .update(schema.clients)
    .set({ deletedAt: now, updatedAt: now })
    .where(eq(schema.clients.id, clientId));
  if (kept) await addArchiveRow(tx, clientId, now, kept.messages.length);
  const { counts, orders, moneyOrders } = found;
  audit.record({
    section: "orders",
    action: "delete",
    entityType: "client",
    entityId: clientId,
    summaryRu: `Персональные данные клиента удалены по его запросу (LGPD). Заказы остались без имени: ${orders.join(", ") || "нет"}${kept ? ". Фото и сообщения в закрытом архиве на 5 лет" : ""}`,
    diff: {
      after: { erased: true, orders, ...counts, moneySettled: moneyOrders, archiveUntil: found.archiveUntil },
    },
  });
  // Last: whatever fails before this leaves no copy behind, and if this fails nothing is erased.
  if (kept && archive) await writeRecord(archive, kept);
}
