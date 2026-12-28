/**
 * Withdrawing an order's active Pix QR at the bank (B-27c, docs/BACKEND.md §4.4). In a file of its
 * own, apart from `manual.ts`, because the worker uses it too (the QR codes of erased clients, C-30b)
 * and plain Node cannot load what the owner's form needs.
 */
import { and, eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { ManualPaymentErrors } from "@/features/finance/manual-payment";
import { formatMoney } from "@/lib/format";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { orderNumber } from "@/server/repositories/db/shared";
import { PixError } from "./errors";
import type { PixProvider } from "./types";

export type ManualPaymentErrorCode =
  "FORBIDDEN" | "NOT_FOUND" | "INVALID" | "NOT_PAYABLE" | "STALE" | "PIX_PAID" | "PIX_UNAVAILABLE";

/** The payment cannot be recorded as asked; nothing was written. */
export class ManualPaymentError extends Error {
  readonly code: ManualPaymentErrorCode;
  readonly errors: ManualPaymentErrors;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: ManualPaymentErrorCode, message: string, errors: ManualPaymentErrors = {}) {
    super(message);
    this.name = "ManualPaymentError";
    this.code = code;
    this.errors = errors;
  }
}

/**
 * Withdraws the order's active Pix QR at the bank and closes our row. Throws
 * `PIX_PAID` when the bank says it was paid, `PIX_UNAVAILABLE` when the bank
 * cannot confirm it is no longer payable. Also used by the owner's manual paid
 * mark (B-14, `src/server/orders/moves.ts`); `whyRu` ends the journal line.
 */
export async function closeActiveCharge(
  tx: DbExecutor,
  audit: AuditRecorder,
  provider: PixProvider,
  order: { id: string; number: number },
  now: Date,
  whyRu = "заказ оплачен другим способом",
): Promise<string | null> {
  const [charge] = await tx
    .select()
    .from(schema.pixCharges)
    .where(and(eq(schema.pixCharges.orderId, order.id), eq(schema.pixCharges.status, "active")))
    .for("update");
  if (!charge) return null;

  let closedAs: "cancelled" | "expired";
  try {
    const bank = await provider.cancelCharge(charge.txid);
    if (bank.state === "paid")
      throw new ManualPaymentError("PIX_PAID", "The client paid this order's Pix QR meanwhile");
    if (bank.state === "active")
      throw new ManualPaymentError("PIX_UNAVAILABLE", "The bank still shows the Pix QR as payable");
    closedAs = bank.state;
  } catch (error) {
    if (error instanceof ManualPaymentError) throw error;
    if (!(error instanceof PixError)) throw error;
    // Unknown to the bank: nobody can pay it. The mock forgets on a restart; on the real
    // bank only a charge that has run out may be unknown, else we cannot be sure.
    const ranOut = charge.expiresAt.getTime() <= now.getTime();
    if (error.code === "CHARGE_NOT_FOUND" && (provider.name === "mock" || ranOut))
      closedAs = ranOut ? "expired" : "cancelled";
    else
      throw new ManualPaymentError("PIX_UNAVAILABLE", `The bank did not withdraw the Pix QR (${error.code})`);
  }

  await tx
    .update(schema.pixCharges)
    .set({ status: closedAs, updatedAt: now })
    .where(eq(schema.pixCharges.id, charge.id));
  audit.record({
    section: "finance",
    action: "update",
    entityType: "pix_charge",
    entityId: charge.id,
    summaryRu: `Pix QR заказа ${orderNumber(order.number)} на ${formatMoney(charge.amountCents)} снят: ${whyRu}`,
    diff: {
      before: { status: "active" },
      after: {
        status: closedAs,
        txid: charge.txid,
        amountCents: charge.amountCents,
        provider: provider.name,
      },
    },
  });
  return charge.txid;
}
