import { describe, expect, it } from "vitest";
import type { LedgerEntry } from "@/demo/finance";
import {
  amountField,
  draftOf,
  lockOf,
  manualCategories,
  MAX_ENTRY_CENTS,
  parseLedgerDraft,
  parseReason,
  sameAsEntry,
  type LedgerDraft,
} from "./ledger-entry";

const today = "2026-12-08";
const draft = (patch: Partial<LedgerDraft> = {}): LedgerDraft => ({
  type: "expense",
  category: "consumables",
  amount: "180,50",
  date: "2026-12-07",
  method: "pix",
  orderNumber: "",
  note: "  Cola   e silicone ",
  ...patch,
});

describe("ledger entry form (B-27)", () => {
  it("reads a row in whole centavos, with the note on one line", () => {
    expect(parseLedgerDraft(draft(), today)).toEqual({
      ok: true,
      value: {
        type: "expense",
        category: "consumables",
        cents: 18_050,
        date: "2026-12-07",
        method: "pix",
        orderNumber: null,
        note: "Cola e silicone",
      },
    });
    const big = parseLedgerDraft(draft({ amount: "R$ 1.234.567,89" }), today);
    expect(big.ok && big.value.cents).toBe(123_456_789);
  });

  it("refuses zero, negative, too big and unreadable amounts", () => {
    const amount = (value: string) => {
      const parsed = parseLedgerDraft(draft({ amount: value }), today);
      return parsed.ok ? parsed.value.cents : parsed.errors.amount;
    };
    expect(amount("0")).toBe("amount");
    expect(amount("-5")).toBe("amount");
    expect(amount("abc")).toBe("amount");
    expect(amount("1,005")).toBe("amount");
    expect(amount("10.000.000,00")).toBe(MAX_ENTRY_CENTS);
    expect(amount("10.000.000,01")).toBe("range");
  });

  it("takes a real day from 2020 up to today", () => {
    const date = (value: string) => {
      const parsed = parseLedgerDraft(draft({ date: value }), today);
      return parsed.ok ? "ok" : parsed.errors.date;
    };
    expect(date(today)).toBe("ok");
    expect(date("2020-01-01")).toBe("ok");
    expect(date("2019-12-31")).toBe("date");
    expect(date("2026-02-30")).toBe("date");
    expect(date("2026-12-09")).toBe("future");
    expect(date("")).toBe("date");
  });

  it("offers every Appendix A category but payouts", () => {
    expect(manualCategories("expense")).not.toContain("payouts");
    expect(manualCategories("income")).toContain("services");
    const payouts = parseLedgerDraft(draft({ category: "payouts" }), today);
    expect(!payouts.ok && payouts.errors.category).toBe("category");
    const wrongType = parseLedgerDraft(draft({ type: "income", category: "consumables" }), today);
    expect(!wrongType.ok && wrongType.errors.category).toBe("category");
    const unknown = parseLedgerDraft(draft({ type: "loan" }), today);
    expect(!unknown.ok && unknown.errors.type).toBe("type");
  });

  it("lets an expense name an order, but never order income", () => {
    const expense = parseLedgerDraft(draft({ orderNumber: "#0142" }), today);
    expect(expense.ok && expense.value.orderNumber).toBe("#0142");
    const income = parseLedgerDraft(
      draft({ type: "income", category: "services", orderNumber: "#0142" }),
      today,
    );
    expect(!income.ok && income.errors.order).toBe("orderIncome");
    const bad = parseLedgerDraft(draft({ orderNumber: "0142; drop" }), today);
    expect(!bad.ok && bad.errors.order).toBe("order");
  });

  it("refuses an unknown method and a long note", () => {
    const method = parseLedgerDraft(draft({ method: "cheque" }), today);
    expect(!method.ok && method.errors.method).toBe("method");
    const note = parseLedgerDraft(draft({ note: "x".repeat(201) }), today);
    expect(!note.ok && note.errors.note).toBe("note");
  });

  it("asks for a 5–300 character reason", () => {
    expect(parseReason("  erro  no   valor ")).toBe("erro no valor");
    expect(parseReason("abcd")).toBeNull();
    expect(parseReason("x".repeat(301))).toBeNull();
  });

  it("locks rows that follow a payment, a payout or an order's payment", () => {
    const row = { type: "expense", category: "consumables", orderNumber: undefined } as const;
    expect(lockOf(row)).toBeNull();
    expect(lockOf({ ...row, linked: "payment" })).toBe("payment");
    expect(lockOf({ ...row, category: "payouts" })).toBe("payout");
    expect(lockOf({ type: "income", category: "services", orderNumber: "#0142" })).toBe("orderIncome");
    expect(lockOf({ type: "income", category: "measurementVisit" })).toBeNull();
  });

  it("fills the form from a row and sees when nothing changed", () => {
    expect(amountField(18_050)).toBe("180,50");
    expect(amountField(5)).toBe("0,05");
    const entry: LedgerEntry = {
      id: "e1",
      date: "2026-12-07",
      type: "expense",
      category: "consumables",
      amountCents: 18_050,
      method: "pix",
      description: { ru: "Cola e silicone", "pt-BR": "Cola e silicone" },
      receipt: false,
    };
    const filled = draftOf(entry, "Cola e silicone");
    const parsed = parseLedgerDraft(filled, today);
    expect(parsed.ok && sameAsEntry(parsed.value, entry, "Cola e silicone")).toBe(true);
    const changed = parseLedgerDraft({ ...filled, amount: "180,51" }, today);
    expect(changed.ok && sameAsEntry(changed.value, entry, "Cola e silicone")).toBe(false);
  });
});
