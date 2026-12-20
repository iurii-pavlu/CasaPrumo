import { describe, expect, it } from "vitest";
import { parseManualPayment, type ManualPaymentDraft } from "./manual-payment";

const today = "2026-12-20";
const draft = (patch: Partial<ManualPaymentDraft> = {}): ManualPaymentDraft => ({
  method: "cash",
  amount: "R$ 1.250,50",
  date: today,
  note: "  Recebido   na visita ",
  ...patch,
});

describe("payment recorded by the owner (B-27c)", () => {
  it("parses cash, card and transfer in whole centavos, with a one-line note", () => {
    expect(parseManualPayment(draft(), today, 200_000)).toEqual({
      ok: true,
      value: { method: "cash", cents: 125_050, date: today, note: "Recebido na visita" },
    });
    for (const method of ["card", "transfer"])
      expect(parseManualPayment(draft({ method }), today, 200_000).ok).toBe(true);
  });

  it("never takes a Pix, nothing above what is due, and no future or impossible day", () => {
    expect(parseManualPayment(draft({ method: "pix" }), today, 200_000)).toEqual({
      ok: false,
      errors: { method: "method" },
    });
    expect(parseManualPayment(draft({ amount: "1250,51" }), today, 125_050)).toMatchObject({
      errors: { amount: "overDue" },
    });
    expect(parseManualPayment(draft({ amount: "1250,50" }), today, 125_050).ok).toBe(true);
    for (const amount of ["", "0", "-10", "abc", "1,234"])
      expect(parseManualPayment(draft({ amount }), today, 200_000)).toMatchObject({
        errors: { amount: "amount" },
      });
    expect(parseManualPayment(draft({ date: "2026-12-21" }), today, 200_000)).toMatchObject({
      errors: { date: "future" },
    });
    for (const date of ["2026-02-30", "2019-12-31", "20/12/2026"])
      expect(parseManualPayment(draft({ date }), today, 200_000)).toMatchObject({ errors: { date: "date" } });
    expect(parseManualPayment(draft({ note: "x".repeat(201) }), today, 200_000)).toMatchObject({
      errors: { note: "note" },
    });
  });
});
