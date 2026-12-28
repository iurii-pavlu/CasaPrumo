/**
 * Hand-typed ledger rows on the server (B-27, docs/BACKEND.md §1, §2, §3):
 * Finance → Операции «+ Операция», and the edit and delete of a row.
 *
 * - Only the active owner writes (the route gate checks Finance edit; this
 *   service checks the person again in `users`); row security (migration 0013)
 *   lets only the owner and the server write `ledger_entries`.
 * - The form is parsed again here (`parseLedgerDraft`): Appendix A categories,
 *   whole centavos > 0 and ≤ R$ 10 000 000, a real day up to today.
 * - Rows booked by a payment or a payout, and income of an order, are not
 *   changed by hand (`lockOf`): they follow those records (invariant 2).
 * - An edit or a delete names the version the owner saw (`updated_at`); a row
 *   changed meanwhile is refused as STALE. Both need a reason. A delete is
 *   soft (`deleted_at`), as for every business record.
 * - A new row identical to one the same person added in the last 2 minutes is
 *   refused as DUPLICATE (a double tap or a retry), unless the owner confirms.
 * - Every write has its journal entry in the same transaction (invariant 7).
 */
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { ledgerEntries, orders, users } from "@/db/schema";
import type { LedgerEntry, LedgerMethod } from "@/demo/finance";
import {
  lockOf,
  parseLedgerDraft,
  parseReason,
  type LedgerDraft,
  type LedgerErrors,
  type LedgerValue,
} from "@/features/finance/ledger-entry";
import { messages } from "@/i18n/messages";
import type { AuditRecorder, DbExecutor } from "@/server/audit";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { localDate, orderNumber } from "@/server/repositories/db/shared";

export type LedgerErrorCode =
  | "FORBIDDEN"
  | "INVALID"
  | "ORDER_NOT_FOUND"
  | "NOT_FOUND"
  | "LOCKED"
  | "STALE"
  | "UNCHANGED"
  | "DUPLICATE"
  | "NO_RECEIPT";

export class LedgerError extends Error {
  readonly code: LedgerErrorCode;
  readonly errors: LedgerErrors;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: LedgerErrorCode, message: string, errors: LedgerErrors = {}) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
    this.errors = errors;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long an identical new row counts as a repeat of the last one. */
export const DUPLICATE_WINDOW_MS = 2 * 60_000;

/** The row as the journal keeps it: no names, the order by its number. */
interface JournalRow {
  type: string;
  category: string;
  amountCents: number;
  date: string;
  method: LedgerMethod;
  order: string | null;
  description: string;
}

export interface SavedLedgerEntry {
  id: string;
  /** The new version (`updated_at`), for the next edit. */
  version: string;
}

type Row = typeof ledgerEntries.$inferSelect;

/** The database keeps «boleto» as null (`payment_method` has no such value, B-06b). */
const dbMethod = (method: LedgerMethod) => (method === "boleto" ? null : method);
const screenMethod = (method: Row["method"]): LedgerMethod => method ?? "boleto";

const ruCategories = messages.ru.finance.categories as Record<string, string>;

function money(cents: number): string {
  const reais = Math.trunc(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `R$ ${reais},${String(cents % 100).padStart(2, "0")}`;
}

const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

const typeRu = { income: "доход", expense: "расход", investment: "инвестиция" } as const;

function describe(row: JournalRow): string {
  const category = ruCategories[row.category] ?? row.category;
  const order = row.order ? `, заказ ${row.order}` : "";
  return `${typeRu[row.type as keyof typeof typeRu] ?? row.type} ${money(row.amountCents)} от ${day(row.date)} (${category}${order})`;
}

/** The version string of a row: its `updated_at` to the millisecond. */
export const versionOf = (row: Pick<Row, "updatedAt">) => row.updatedAt.toISOString();

/**
 * The `updated_at` of a change: `at`, but always at least a millisecond after
 * the version the owner opened, so a change saved in the same millisecond (or
 * with the clock behind) still makes that version STALE.
 */
export const nextVersion = (row: Pick<Row, "updatedAt">, at: Date) =>
  at.getTime() > row.updatedAt.getTime() ? at : new Date(row.updatedAt.getTime() + 1);

export async function assertOwner(tx: DbExecutor, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new LedgerError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new LedgerError("FORBIDDEN", "Only the active owner writes the ledger");
  // Row security: the transaction acts as the owner (owner and server write the ledger).
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));
}

/**
 * Parses the form. «transfer» is kept only on a row that already has it (the
 * form offers it nowhere else), so a new row or another row never takes it.
 */
function parse(draft: LedgerDraft, at: Date, stored: Row["method"] = null): LedgerValue {
  const parsed = parseLedgerDraft(draft, localDate(at));
  if (!parsed.ok) throw new LedgerError("INVALID", "The ledger row is not valid", parsed.errors);
  if (parsed.value.method === "transfer" && stored !== "transfer")
    throw new LedgerError("INVALID", "A new row is not booked as a transfer", { method: "method" });
  return parsed.value;
}

/** The order a row names: id and city, or ORDER_NOT_FOUND. */
async function orderOf(tx: DbExecutor, number: string | null) {
  if (number === null) return null;
  const n = Number(number.slice(1));
  const [order] = await tx
    .select({ id: orders.id, cityId: orders.cityId, number: orders.number })
    .from(orders)
    .where(and(eq(orders.number, n), isNull(orders.deletedAt)));
  if (!order) throw new LedgerError("ORDER_NOT_FOUND", `Order ${number} does not exist`, { order: "order" });
  return order;
}

/** The description kept on the row: the owner's note, else the category's name. */
const descriptionOf = (value: LedgerValue) => value.note || ruCategories[value.category] || value.category;

async function numberOfOrder(tx: DbExecutor, orderId: string | null): Promise<string | null> {
  if (orderId === null) return null;
  const [order] = await tx.select({ number: orders.number }).from(orders).where(eq(orders.id, orderId));
  return order ? orderNumber(order.number) : null;
}

async function journalRow(tx: DbExecutor, row: Row): Promise<JournalRow> {
  return {
    type: row.type,
    category: row.category,
    amountCents: row.amountCents,
    date: row.date,
    method: screenMethod(row.method),
    order: await numberOfOrder(tx, row.orderId),
    description: row.description,
  };
}

/** A stored row in the journal's words: type, amount, day, category, order; never its free text. */
export const describeLedgerRow = async (tx: DbExecutor, row: Row) => describe(await journalRow(tx, row));

/** Why a stored row cannot be changed by hand, or null. */
async function lockOfRow(tx: DbExecutor, row: Row) {
  return lockOf({
    type: row.type,
    category: row.category as LedgerEntry["category"],
    orderNumber: (await numberOfOrder(tx, row.orderId)) ?? undefined,
    // A refund's minus line (S1) follows its refund, a record of the payment, like the payment's own row.
    ...(row.paymentId || row.refundId
      ? { linked: "payment" as const }
      : row.payoutId
        ? { linked: "payout" as const }
        : {}),
  });
}

/** Locks a live row for an edit or a delete and checks it may change. */
async function lockedRow(tx: DbExecutor, id: string, version: string): Promise<Row> {
  if (!UUID.test(id)) throw new LedgerError("NOT_FOUND", "No such ledger row");
  const [row] = await tx
    .select()
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.id, id), isNull(ledgerEntries.deletedAt)))
    .for("update");
  if (!row) throw new LedgerError("NOT_FOUND", "No such ledger row");
  const lock = await lockOfRow(tx, row);
  if (lock) throw new LedgerError("LOCKED", `This row follows its ${lock} and is not changed by hand`);
  if (versionOf(row) !== version) throw new LedgerError("STALE", "The row changed since the owner opened it");
  return row;
}

export interface NewLedgerRequest {
  draft: LedgerDraft;
  /** The owner saw the DUPLICATE warning and adds the row anyway. */
  allowDuplicate?: boolean;
}

/** Adds a hand-typed row, inside the caller's `withAudit` transaction. */
export async function createLedgerEntry(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: NewLedgerRequest,
  at: Date = new Date(),
): Promise<SavedLedgerEntry> {
  await assertOwner(tx, actorId);
  const value = parse(request.draft, at);
  const order = await orderOf(tx, value.orderNumber);
  const description = descriptionOf(value);

  // One person's saves wait for each other, so a double tap sees the first row.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cp:ledger:create'), hashtext(${actorId}))`);
  if (request.allowDuplicate !== true) {
    const [same] = await tx
      .select({ id: ledgerEntries.id })
      .from(ledgerEntries)
      .where(
        and(
          isNull(ledgerEntries.deletedAt),
          eq(ledgerEntries.createdBy, actorId),
          gte(ledgerEntries.createdAt, new Date(at.getTime() - DUPLICATE_WINDOW_MS)),
          eq(ledgerEntries.type, value.type),
          eq(ledgerEntries.category, value.category),
          eq(ledgerEntries.amountCents, value.cents),
          eq(ledgerEntries.date, value.date),
          dbMethod(value.method) === null
            ? isNull(ledgerEntries.method)
            : eq(ledgerEntries.method, dbMethod(value.method)!),
          order ? eq(ledgerEntries.orderId, order.id) : isNull(ledgerEntries.orderId),
          eq(ledgerEntries.description, description),
        ),
      )
      .limit(1);
    if (same) throw new LedgerError("DUPLICATE", "The same row was added a moment ago");
  }

  const [row] = await tx
    .insert(ledgerEntries)
    .values({
      type: value.type,
      category: value.category,
      amountCents: value.cents,
      date: value.date,
      method: dbMethod(value.method),
      description,
      orderId: order?.id ?? null,
      cityId: order?.cityId ?? null,
      createdBy: actorId,
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  const after = await journalRow(tx, row!);
  audit.record({
    section: "finance",
    action: "create",
    entityType: "ledger_entry",
    entityId: row!.id,
    summaryRu: `Операция добавлена: ${describe(after)}`,
    diff: { after },
  });
  return { id: row!.id, version: versionOf(row!) };
}

export interface LedgerEditRequest {
  id: string;
  /** `updated_at` of the row the owner opened. */
  version: string;
  draft: LedgerDraft;
  reason: string;
}

/** Changes a hand-typed row, inside the caller's `withAudit` transaction. */
export async function updateLedgerEntry(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: LedgerEditRequest,
  at: Date = new Date(),
): Promise<SavedLedgerEntry> {
  await assertOwner(tx, actorId);
  parse(request.draft, at, "transfer");
  const reason = parseReason(request.reason);
  if (reason === null) throw new LedgerError("INVALID", "An edit needs a reason", { reason: "reason" });
  const row = await lockedRow(tx, request.id, request.version);
  const value = parse(request.draft, at, row.method);
  const order = await orderOf(tx, value.orderNumber);

  const before = await journalRow(tx, row);
  const next = {
    type: value.type,
    category: value.category,
    amountCents: value.cents,
    date: value.date,
    method: dbMethod(value.method),
    description: descriptionOf(value),
    orderId: order?.id ?? null,
    // A row without an order keeps the city it had; an order gives its own.
    cityId: order ? order.cityId : row.orderId === null ? row.cityId : null,
  };
  const after: JournalRow = {
    ...before,
    type: next.type,
    category: next.category,
    amountCents: next.amountCents,
    date: next.date,
    method: value.method,
    // The order as the system writes it («#142» typed → «#0142»).
    order: order ? orderNumber(order.number) : null,
    description: next.description,
  };
  if (JSON.stringify(before) === JSON.stringify(after)) throw new LedgerError("UNCHANGED", "Nothing changed");

  const [saved] = await tx
    .update(ledgerEntries)
    .set({ ...next, updatedAt: nextVersion(row, at) })
    .where(eq(ledgerEntries.id, row.id))
    .returning();
  audit.record({
    section: "finance",
    action: "update",
    entityType: "ledger_entry",
    entityId: row.id,
    summaryRu: `Операция исправлена: ${describe(before)} → ${describe(after)}. Причина: ${reason}`,
    diff: { before, after, reason },
  });
  return { id: row.id, version: versionOf(saved!) };
}

export interface LedgerDeleteRequest {
  id: string;
  version: string;
  reason: string;
}

/** Soft-deletes a hand-typed row, inside the caller's `withAudit` transaction. */
export async function deleteLedgerEntry(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: LedgerDeleteRequest,
  at: Date = new Date(),
): Promise<{ id: string }> {
  await assertOwner(tx, actorId);
  const reason = parseReason(request.reason);
  if (reason === null) throw new LedgerError("INVALID", "A delete needs a reason", { reason: "reason" });
  const row = await lockedRow(tx, request.id, request.version);
  const before = await journalRow(tx, row);
  await tx
    .update(ledgerEntries)
    .set({ deletedAt: at, updatedAt: nextVersion(row, at) })
    .where(eq(ledgerEntries.id, row.id));
  audit.record({
    section: "finance",
    action: "delete",
    entityType: "ledger_entry",
    entityId: row.id,
    summaryRu: `Операция удалена: ${describe(before)}. Причина: ${reason}`,
    diff: { before, reason },
  });
  return { id: row.id };
}
