/**
 * «Оплата получена»: the owner records money an order received outside Pix
 * (cash, card on the terminal, bank transfer), as an advance or as the
 * payment itself (B-27c). Pure and shared by the screen and the server; the
 * server parses again and never trusts the screen's numbers (docs/BACKEND.md §1).
 *
 * Rules:
 * - Method: cash, card or transfer. A Pix is never typed: it is booked from
 *   the bank's own record (B-24), or matched from the unmatched inbox (B-25a).
 * - Amount in whole centavos, more than zero and at most what the order still
 *   owes (its final amount less its confirmed payments): a typed overpayment
 *   is a typing mistake, and money already received must not be counted twice.
 * - The day is a real date from 01/01/2020 to today (São Paulo).
 * - A note of up to 200 characters, kept in the journal.
 */
import type { LedgerMethod } from "@/demo/finance";
import { cleanText, EARLIEST_ENTRY_DAY, NOTE_MAX } from "./ledger-entry";
import { isCalendarDay, parseOpeningCashAmount } from "./opening-cash";

export const manualPaymentMethods = ["cash", "card", "transfer"] as const satisfies readonly LedgerMethod[];
export type ManualPaymentMethod = (typeof manualPaymentMethods)[number];

/** What the form sends: strings only. */
export interface ManualPaymentDraft {
  method: string;
  amount: string;
  date: string;
  note: string;
}

export interface ManualPaymentValue {
  method: ManualPaymentMethod;
  cents: number;
  date: string;
  note: string;
}

export type ManualPaymentField = "method" | "amount" | "date" | "note";
export type ManualPaymentErrors = Partial<
  Record<ManualPaymentField, "method" | "amount" | "overDue" | "date" | "future" | "note">
>;

export type ManualPaymentParse =
  { ok: true; value: ManualPaymentValue } | { ok: false; errors: ManualPaymentErrors };

const isMethod = (value: string): value is ManualPaymentMethod =>
  (manualPaymentMethods as readonly string[]).includes(value);

/** Checks the form against `today` (São Paulo) and what the order still owes. */
export function parseManualPayment(
  draft: ManualPaymentDraft,
  today: string,
  dueCents: number,
): ManualPaymentParse {
  const errors: ManualPaymentErrors = {};
  if (!isMethod(draft.method)) errors.method = "method";

  const cents = parseOpeningCashAmount(draft.amount);
  if (cents === null || cents <= 0) errors.amount = "amount";
  else if (cents > dueCents) errors.amount = "overDue";

  const date = draft.date.trim();
  if (!isCalendarDay(date) || date < EARLIEST_ENTRY_DAY) errors.date = "date";
  else if (date > today) errors.date = "future";

  const note = cleanText(draft.note);
  if (note.length > NOTE_MAX) errors.note = "note";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { method: draft.method as ManualPaymentMethod, cents: cents!, date, note } };
}
