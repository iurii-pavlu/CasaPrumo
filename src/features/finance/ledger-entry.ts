/**
 * The «+ Операция» form and its edit and delete (B-27): a ledger row typed by
 * the owner. Pure and shared by the screen and the server; the server parses
 * again and never trusts the screen's numbers (docs/BACKEND.md §1).
 *
 * Rules:
 * - Type and category from PLANNER_DEV Appendix A (`ledgerCategories`); the
 *   «payouts» category is booked from the Выплаты tab only, so a period is
 *   never paid twice.
 * - Amount in whole centavos, more than zero and at most R$ 10 000 000.
 * - The day is a real date from 01/01/2020 to today (São Paulo).
 * - Income tied to an order is not typed by hand: an order is paid by its
 *   payments (invariant 2), so a hand-typed row would not count towards the
 *   order and the client could be charged again. Expenses and investments may
 *   name an order (consumables of a job…).
 * - An edit or a delete needs a reason (5–300 characters), kept in the journal.
 */
import {
  ledgerCategories,
  type LedgerCategory,
  type LedgerEntry,
  type LedgerMethod,
  type LedgerType,
} from "@/demo/finance";
import { isCalendarDay, parseOpeningCashAmount, REASON_MAX, REASON_MIN } from "./opening-cash";

/** A row above R$ 10 000 000 is a typing mistake for this business. */
export const MAX_ENTRY_CENTS = 1_000_000_000;
export const EARLIEST_ENTRY_DAY = "2020-01-01";
export const NOTE_MAX = 200;
export { REASON_MAX, REASON_MIN };

export const ledgerTypes: readonly LedgerType[] = ["expense", "income", "investment"];

/** Methods a hand-typed row may take; «transfer» only stays on rows that already have it. */
export const entryMethods: readonly LedgerMethod[] = ["pix", "card", "cash", "boleto", "transfer"];

/** Categories the form offers for a type: all of Appendix A but payouts. */
export const manualCategories = (type: LedgerType): readonly LedgerCategory[] =>
  ledgerCategories[type].filter((c) => c !== "payouts");

/** What the form sends: strings only. */
export interface LedgerDraft {
  type: string;
  category: string;
  amount: string;
  date: string;
  method: string;
  /** Order number as shown («#0142»), or "" for none. */
  orderNumber: string;
  note: string;
}

export interface LedgerValue {
  type: LedgerType;
  category: LedgerCategory;
  cents: number;
  date: string;
  method: LedgerMethod;
  orderNumber: string | null;
  note: string;
}

export type LedgerField = "type" | "category" | "amount" | "date" | "method" | "order" | "note" | "reason";
export type LedgerErrors = Partial<
  Record<
    LedgerField,
    | "type"
    | "category"
    | "amount"
    | "range"
    | "date"
    | "future"
    | "method"
    | "order"
    | "orderIncome"
    | "note"
    | "reason"
  >
>;

export type LedgerParse = { ok: true; value: LedgerValue } | { ok: false; errors: LedgerErrors };

const ORDER_NUMBER = /^#\d{1,9}$/;

const isType = (value: string): value is LedgerType => (ledgerTypes as readonly string[]).includes(value);

/** One line, single spaces: what the journal and the row keep. */
export const cleanText = (value: string) => value.trim().replace(/\s+/g, " ");

/** Checks the form against `today` (São Paulo). */
export function parseLedgerDraft(draft: LedgerDraft, today: string): LedgerParse {
  const errors: LedgerErrors = {};
  const type = draft.type;
  if (!isType(type)) errors.type = "type";
  const category = draft.category as LedgerCategory;
  if (isType(type) && !manualCategories(type).includes(category)) errors.category = "category";

  const cents = parseOpeningCashAmount(draft.amount);
  if (cents === null || cents <= 0) errors.amount = "amount";
  else if (cents > MAX_ENTRY_CENTS) errors.amount = "range";

  const date = draft.date.trim();
  if (!isCalendarDay(date) || date < EARLIEST_ENTRY_DAY) errors.date = "date";
  else if (date > today) errors.date = "future";

  const method = draft.method as LedgerMethod;
  if (!entryMethods.includes(method)) errors.method = "method";

  const order = draft.orderNumber.trim();
  if (order !== "" && !ORDER_NUMBER.test(order)) errors.order = "order";
  else if (order !== "" && type === "income") errors.order = "orderIncome";

  const note = cleanText(draft.note);
  if (note.length > NOTE_MAX) errors.note = "note";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      type: type as LedgerType,
      category,
      cents: cents!,
      date,
      method,
      orderNumber: order === "" ? null : order,
      note,
    },
  };
}

/** A reason for an edit or a delete, or null when it is too short or too long. */
export function parseReason(reason: string): string | null {
  const clean = cleanText(reason);
  return clean.length >= REASON_MIN && clean.length <= REASON_MAX ? clean : null;
}

/**
 * Why a row cannot be changed by hand, or null when it can. Rows booked by a
 * payment (a Pix, matched or not) or a payout follow those records; order
 * income is the order's payment (see above).
 */
export function lockOf(
  entry: Pick<LedgerEntry, "type" | "category" | "orderNumber" | "linked">,
): "payment" | "payout" | "orderIncome" | null {
  if (entry.linked) return entry.linked;
  if (entry.category === "payouts") return "payout";
  if (entry.type === "income" && entry.orderNumber) return "orderIncome";
  return null;
}

/** "1180,50" for the amount field. */
export function amountField(cents: number): string {
  return `${Math.trunc(cents / 100)},${String(cents % 100).padStart(2, "0")}`;
}

/** The form filled with a row, for an edit. */
export function draftOf(entry: LedgerEntry, note: string): LedgerDraft {
  return {
    type: entry.type,
    category: entry.category,
    amount: amountField(entry.amountCents),
    date: entry.date,
    method: entry.method,
    orderNumber: entry.orderNumber ?? "",
    note,
  };
}

/** True when the form would change nothing in the row. */
export function sameAsEntry(value: LedgerValue, entry: LedgerEntry, note: string): boolean {
  return (
    value.type === entry.type &&
    value.category === entry.category &&
    value.cents === entry.amountCents &&
    value.date === entry.date &&
    value.method === entry.method &&
    value.orderNumber === (entry.orderNumber ?? null) &&
    value.note === note
  );
}
