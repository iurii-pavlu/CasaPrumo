/**
 * The Pix charge of an order (B-23, docs/BACKEND.md §3 invariant 3, §4.4).
 *
 * One path only: the installer's Finish (`runJobCommand`, src/server/installer)
 * calls `ensureOrderCharge` once the order waits for its money, and a repeated
 * Finish calls it again to show the same QR or to replace one that ran out.
 * Nothing else creates a charge.
 *
 * - The amount comes from the database, never from the phone: the order's
 *   `final_amount_cents` less its confirmed payments (an advance), in integer
 *   centavos (invariant 1).
 * - One active charge per order (invariant 3; the partial unique index of
 *   `pix_charges` checks it too). The txid is the order id without dashes
 *   (32 hex characters) and a 3-digit attempt number: 35 characters, inside
 *   `[a-zA-Z0-9]{26,35}`. Attempt n + 1 comes only after attempt n expired or
 *   was cancelled, so the bank's idempotent `PUT /cob/{txid}` makes a retry
 *   after a lost answer or a rolled-back transaction return the same charge.
 * - Every write (a new charge, a charge closed because it ran out) has its
 *   journal entry in the same transaction (invariant 7).
 *
 * The caller holds the order row lock (`FOR UPDATE`) for the whole call, so two
 * phones finishing the same order are served one after the other; the bank is
 * called inside that transaction, which is why only this one order waits.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import type { PixView } from "@/features/installer/job-flow";
import { formatMoney } from "@/lib/format";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { settingAt } from "@/server/quotes/rules";
import { orderNumber } from "@/server/repositories/db/shared";
import { PixError } from "./errors";
import type { PixCharge, PixProvider } from "./types";

/** `settings.key`: `{ chargeExpiresMinutes }`, how long a QR made at Finish stays payable. */
export const PIX_RULES_KEY = "pix.rules";

export interface PixRules {
  /** Minutes a charge stays payable (BCB `calendario.expiracao`), default 60. */
  chargeExpiresMinutes: number;
}

export const defaultPixRules: Readonly<PixRules> = { chargeExpiresMinutes: 60 };

/** 5 minutes to 7 days (the provider's own limits are 1 minute and 7 days). */
export const pixRulesValue = z
  .object({
    chargeExpiresMinutes: z
      .int()
      .min(5)
      .max(7 * 24 * 60),
  })
  .strict();

/** Most charges one order can have: the attempt number has three digits. */
export const MAX_ATTEMPTS = 999;

/** How many txids a single call tries past ones the bank already holds for another amount. */
const SKIP_LIMIT = 5;

/** A charge that ends within this time is checked with the bank before it is shown again. */
const RENEW_MARGIN_MS = 2 * 60_000;

export type ChargeErrorCode =
  "AMOUNT_MISSING" | "CHARGE_STALE" | "CHARGE_UNKNOWN" | "TXID_EXHAUSTED" | "SETTINGS_INVALID";

/** A charge that cannot be made; the order stays as it is (the phone shows why, the owner sees it). */
export class ChargeError extends Error {
  readonly code: ChargeErrorCode;
  readonly details: Record<string, unknown>;
  // No parameter properties: plain Node (seed, worker) strips types but does not transform them.
  constructor(code: ChargeErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ChargeError";
    this.code = code;
    this.details = details;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** txid of attempt `attempt` (1–999) of an order: its uuid without dashes and the attempt, 35 characters. */
export function txidFor(orderId: string, attempt: number): string {
  if (!UUID.test(orderId)) throw new Error(`txidFor: "${orderId}" is not an order id`);
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > MAX_ATTEMPTS)
    throw new ChargeError("TXID_EXHAUSTED", "No attempt number left for this order", { attempt });
  return `${orderId.replaceAll("-", "").toLowerCase()}${String(attempt).padStart(3, "0")}`;
}

/** The attempt number of a txid made by `txidFor` for this order, else 0. */
export function attemptOf(orderId: string, txid: string): number {
  const prefix = orderId.replaceAll("-", "").toLowerCase();
  if (txid.length !== prefix.length + 3 || !txid.startsWith(prefix)) return 0;
  const n = Number(txid.slice(prefix.length));
  return Number.isInteger(n) ? n : 0;
}

/** The rules in force at `at`; a stored value that does not parse stops the charge. */
export async function loadPixRules(db: DbExecutor, at: Date): Promise<PixRules> {
  const value = await settingAt(db, PIX_RULES_KEY, at);
  if (value === undefined) return defaultPixRules;
  const parsed = pixRulesValue.safeParse(value);
  if (!parsed.success)
    throw new ChargeError("SETTINGS_INVALID", `Setting "${PIX_RULES_KEY}" is not valid`, {
      key: PIX_RULES_KEY,
    });
  return parsed.data;
}

type ChargeRow = typeof schema.pixCharges.$inferSelect;
type OrderRow = typeof schema.orders.$inferSelect;

/** The phone's view of a stored charge at `now`. */
export function pixViewOf(
  row: Pick<ChargeRow, "status" | "amountCents" | "qrPayload" | "expiresAt" | "provider">,
  now: Date,
): PixView | null {
  const testMode = row.provider === "mock";
  const amountCents = Number(row.amountCents);
  if (row.status === "active" && row.expiresAt.getTime() > now.getTime() && row.qrPayload)
    return {
      state: "active",
      amountCents,
      qrPayload: row.qrPayload,
      expiresAt: row.expiresAt.toISOString(),
      testMode,
    };
  if (row.status === "active" || row.status === "expired") return { state: "expired", amountCents, testMode };
  if (row.status === "paid") return { state: "confirming", amountCents, testMode };
  return null;
}

/** What is still due on the order: its final amount less the confirmed payments (invariant 2). */
export async function amountDue(tx: DbExecutor, order: Pick<OrderRow, "id" | "finalAmountCents">) {
  const totalCents = order.finalAmountCents;
  if (totalCents === null || totalCents <= 0)
    throw new ChargeError("AMOUNT_MISSING", "The order has no amount to charge", { orderId: order.id });
  const [paid] = await tx
    .select({ confirmed: sql<string>`coalesce(sum(${schema.payments.amountCents}), 0)::text` })
    .from(schema.payments)
    .where(and(eq(schema.payments.orderId, order.id), eq(schema.payments.status, "confirmed")));
  const confirmedCents = Number(paid?.confirmed ?? 0);
  return { totalCents, confirmedCents, dueCents: totalCents - confirmedCents };
}

/** Orders that wait for money (BACKEND §4.4): only these get a charge. */
const WAITING: ReadonlySet<string> = new Set(["awaiting_payment", "partially_paid"]);

export interface EnsureChargeResult {
  view: PixView | null;
  /** A charge row was written (created or closed): the journal has entries. */
  wrote: boolean;
}

/**
 * The order's charge for what is still due: the active one, or a new one when
 * there is none or it ran out. Call with the order row locked, inside the
 * transaction that will hold the journal entries. Returns `view: null` when
 * the order does not wait for money (nothing to charge). Throws ChargeError or
 * PixError (the bank's side); then nothing was written.
 */
export async function ensureOrderCharge(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  order: OrderRow,
  now: Date,
): Promise<EnsureChargeResult> {
  if (!WAITING.has(order.status) || order.deletedAt) return { view: null, wrote: false };
  const { dueCents } = await amountDue(tx, order);
  if (dueCents <= 0) return { view: null, wrote: false };
  const label = orderNumber(order.number);

  const rows = await tx
    .select()
    .from(schema.pixCharges)
    .where(eq(schema.pixCharges.orderId, order.id))
    .orderBy(asc(schema.pixCharges.createdAt), asc(schema.pixCharges.txid));
  const active = rows.find((r) => r.status === "active");

  if (active) {
    const amount = Number(active.amountCents);
    if (amount === dueCents && active.expiresAt.getTime() - now.getTime() > RENEW_MARGIN_MS)
      return { view: pixViewOf(active, now), wrote: false };

    // Near its end, run out, or for another amount: the bank says what it is now.
    let bank: PixCharge | null;
    try {
      bank = await provider.getCharge(active.txid);
    } catch (error) {
      if (!(error instanceof PixError && error.code === "CHARGE_NOT_FOUND")) throw error;
      bank = null;
    }
    if (bank?.state === "paid")
      // Paid at the bank: the payment is booked by the webhook (B-24); never a second QR.
      return {
        view: { state: "confirming", amountCents: amount, testMode: active.provider === "mock" },
        wrote: false,
      };
    if (bank?.state === "active") {
      // Still payable, for an amount that is no longer due: the charge must be closed first (B-24 / the owner).
      if (amount !== dueCents || bank.amountCents !== amount)
        throw new ChargeError("CHARGE_STALE", "The active charge is for another amount than is due", {
          orderNumber: label,
        });
      return { view: pixViewOf(active, now), wrote: false };
    }
    // The real bank does not know a charge of ours that has not run out yet: never put a second
    // payable QR next to it on a guess; the owner checks (the stand-in bank forgets on a restart).
    if (bank === null && active.provider !== "mock" && active.expiresAt.getTime() > now.getTime())
      throw new ChargeError(
        "CHARGE_UNKNOWN",
        "The bank does not know an active charge that has not run out",
        {
          orderNumber: label,
        },
      );
    // Run out or cancelled at the bank (or unknown to it: nobody can pay it): close ours, then a new one.
    const closedAs = bank?.state ?? "cancelled";
    await tx
      .update(schema.pixCharges)
      .set({ status: closedAs, updatedAt: now })
      .where(and(eq(schema.pixCharges.id, active.id), eq(schema.pixCharges.status, "active")));
    audit.record({
      section: "finance",
      action: "update",
      entityType: "pix_charge",
      entityId: active.id,
      summaryRu: `Счёт Pix по заказу ${label} ${
        closedAs === "expired" ? "истёк" : bank ? "отменён в банке" : "закрыт: банк его не знает"
      }`,
      diff: { before: { status: "active" }, after: { status: closedAs, txid: active.txid } },
    });
    // No `wrote` result here: a close without the new charge is rolled back with it (an error below).
  }

  const { chargeExpiresMinutes } = await loadPixRules(tx, now);
  // After the highest attempt stored, never a txid already used: a skipped txid has no row,
  // so counting rows would fall behind (and the stand-in bank forgets its charges on a restart).
  const used = new Set(rows.map((r) => r.txid));
  const first = Math.max(0, ...rows.map((r) => attemptOf(order.id, r.txid))) + 1;
  for (let attempt = first; attempt < first + SKIP_LIMIT; attempt += 1) {
    if (attempt > MAX_ATTEMPTS) break;
    const txid = txidFor(order.id, attempt);
    if (used.has(txid)) continue;
    let charge: PixCharge;
    try {
      charge = await provider.createCharge({
        txid,
        amountCents: dueCents,
        expiresInSeconds: chargeExpiresMinutes * 60,
        payerMessage: `Casa Prumo · pedido ${label}`,
      });
    } catch (error) {
      // The bank holds this txid for another amount: a charge of an earlier, rolled-back call, never shown.
      if (error instanceof PixError && error.code === "TXID_CONFLICT") continue;
      throw error;
    }
    // A txid the bank already closed, or an answer that is not the charge asked for: take the next one.
    if (charge.txid !== txid || charge.state !== "active" || charge.amountCents !== dueCents) continue;
    // One handed back for a retried txid may be near its end: the client needs time to pay.
    if (charge.expiresAt.getTime() - now.getTime() <= RENEW_MARGIN_MS) continue;

    const [row] = await tx
      .insert(schema.pixCharges)
      .values({
        orderId: order.id,
        txid,
        amountCents: dueCents,
        expiresAt: charge.expiresAt,
        status: "active",
        qrPayload: charge.qrPayload,
        provider: provider.name,
      })
      .returning();
    const testMode = provider.name === "mock";
    audit.record({
      section: "finance",
      action: "create",
      entityType: "pix_charge",
      entityId: row.id,
      summaryRu: `Создан счёт Pix на ${formatMoney(dueCents)} по заказу ${label}${testMode ? " (тестовый режим, без банка)" : ""}`,
      // Never the QR text: it is the payable charge itself.
      diff: {
        after: {
          orderId: order.id,
          txid,
          amountCents: dueCents,
          expiresAt: charge.expiresAt.toISOString(),
          provider: provider.name,
          attempt,
        },
      },
    });
    return { view: pixViewOf(row, now), wrote: true };
  }
  throw new ChargeError("TXID_EXHAUSTED", "The bank refused every new txid for this order", {
    orderNumber: label,
  });
}

/**
 * What the phone shows for each order that waits for money (B-23): its active
 * charge, else its latest one (run out, or paid at the bank and not booked
 * yet), else `missing` (no QR was made: Finish again asks for one). Orders
 * that do not wait for money get no entry. Reads with the caller's row scope:
 * an installer sees the charges of their own orders only (B-11).
 */
export async function orderPixViews(
  tx: DbExecutor,
  orders: readonly Pick<OrderRow, "id" | "status">[],
  now: Date,
): Promise<Map<string, PixView>> {
  const waiting = orders.filter((o) => WAITING.has(o.status)).map((o) => o.id);
  const views = new Map<string, PixView>();
  if (waiting.length === 0) return views;
  const rows = await tx
    .select()
    .from(schema.pixCharges)
    .where(inArray(schema.pixCharges.orderId, waiting))
    .orderBy(asc(schema.pixCharges.createdAt), asc(schema.pixCharges.txid));
  for (const id of waiting) {
    const own = rows.filter((r) => r.orderId === id);
    const pick = own.find((r) => r.status === "active") ?? own.at(-1);
    views.set(id, (pick && pixViewOf(pick, now)) ?? { state: "missing" });
  }
  return views;
}
