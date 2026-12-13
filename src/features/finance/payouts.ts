/**
 * Payouts for S-14 «Выплаты» (A-24a). Pure functions over `payouts`-shaped
 * records so Phase B can reuse them in the finance service. Money in centavos.
 */
import type { LedgerEntry, Payout, PaymentMethod } from "@/demo/finance";
import type { Role } from "@/demo/types";
import { sumCents } from "@/lib/money";
import { canEditFinance } from "@/lib/permissions";

export interface PayoutTotals {
  dueCents: number;
  paidCents: number;
  /** Earliest due date among unpaid payouts, null when nothing is due. */
  nextDueDate: string | null;
}

export function payoutTotals(payouts: readonly Payout[]): PayoutTotals {
  const due = payouts.filter((p) => p.status === "due");
  return {
    dueCents: sumCents(due.map((p) => p.accruedCents)),
    paidCents: sumCents(payouts.filter((p) => p.status === "paid").map((p) => p.accruedCents)),
    nextDueDate: due.map((p) => p.dueDate).sort()[0] ?? null,
  };
}

export interface MarkPaidInput {
  paidOn: string;
  method: PaymentMethod;
  proof: boolean;
}

/**
 * Marks a payout paid and returns the ledger expense it creates: on a cash
 * basis the installer's pay becomes a cost on the payout day. A payout can be
 * paid only once (no second expense for the same period), and only by a role
 * that may write finance (`canEditFinance`, owner only): the check lives here,
 * not only in the UI, so the Phase B finance service inherits it.
 */
export function markPayoutPaid(
  role: Role,
  payout: Payout,
  input: MarkPaidInput,
  describe: (payout: Payout) => LedgerEntry["description"],
): { payout: Payout; entry: Omit<LedgerEntry, "id"> } {
  if (!canEditFinance(role)) throw new Error(`Role ${role} cannot mark payouts paid`);
  if (payout.status === "paid") throw new Error(`Payout ${payout.id} is already paid`);
  if (payout.accruedCents <= 0) throw new Error(`Payout ${payout.id} has nothing to pay`);
  return {
    payout: { ...payout, status: "paid", paidOn: input.paidOn, method: input.method, proof: input.proof },
    entry: {
      date: input.paidOn,
      type: "expense",
      category: "payouts",
      amountCents: payout.accruedCents,
      method: input.method,
      description: describe(payout),
      receipt: input.proof,
      personId: payout.personId,
    },
  };
}

/** Days from `today` to `date` (negative when the date has passed). */
export function daysUntil(today: string, date: string): number {
  return Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
}
