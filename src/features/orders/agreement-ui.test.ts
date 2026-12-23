import { describe, expect, it } from "vitest";
import { draftOf, initialFields, needsReason, reassignLead, type AgreementFields } from "./agreement-ui";
import type { OrderAgreement } from "./data";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-22T12:00:00Z");

const open: OrderAgreement = {
  agreedCents: null,
  quote: { id: "q-1", totalCents: 150_528 },
  visit: null,
  team: [],
  amountChangeable: false,
  agreeable: true,
};
const people = [
  { id: A, name: "Ana" },
  { id: B, name: "Bruno" },
];

describe("«Клиент согласился» form (B1b)", () => {
  it("opens with the quote's total, the first person at 100 % and today", () => {
    expect(initialFields(open, people, "2026-12-22")).toEqual({
      amount: "1505,28",
      reason: "",
      team: [{ userId: A, percent: "100" }],
      visitDate: "2026-12-22",
      visitTime: "09:00",
      minutes: "",
    });
    expect(initialFields({ ...open, quote: null }, people, "2026-12-22").amount).toBe("");
  });

  it("asks for a reason only when the amount is not the quote's", () => {
    expect(needsReason({ amount: "1.505,28" }, open)).toBe(false);
    expect(needsReason({ amount: "1500" }, open)).toBe(true);
    expect(needsReason({ amount: "1505,28" }, { ...open, quote: null })).toBe(true);
  });

  it("builds the server's draft from typed text, with the shared rules", () => {
    const fields: AgreementFields = {
      ...initialFields(open, people, "2026-12-22"),
      team: [
        { userId: A, percent: "60" },
        { userId: B, percent: "40%" },
      ],
      minutes: "120",
    };
    expect(draftOf(fields, open, NOW)).toEqual({
      ok: true,
      draft: {
        quoteId: "q-1",
        amountCents: 150_528,
        team: [
          { userId: A, shareBp: 6_000 },
          { userId: B, shareBp: 4_000 },
        ],
        visitDate: "2026-12-22",
        visitTime: "09:00",
        plannedMinutes: 120,
      },
    });
    expect(draftOf({ ...fields, amount: "abc" }, open, NOW)).toMatchObject({
      ok: false,
      errors: { amount: "invalid", amountReason: "required" },
    });
    expect(draftOf({ ...fields, team: [{ userId: A, percent: "cem" }] }, open, NOW)).toMatchObject({
      ok: false,
      errors: { team: "share" },
    });
    expect(draftOf({ ...fields, amount: "1400", reason: "Desconto" }, open, NOW)).toMatchObject({
      ok: true,
      draft: { amountCents: 140_000, amountReason: "Desconto" },
    });
  });

  it("«Сменить мастера» gives the lead's share to the new lead", () => {
    expect(reassignLead([{ userId: A, shareBp: 10_000 }], B)).toEqual([{ userId: B, shareBp: 10_000 }]);
    expect(
      reassignLead(
        [
          { userId: A, shareBp: 6_000 },
          { userId: B, shareBp: 3_000 },
          { userId: C, shareBp: 1_000 },
        ],
        B,
      ),
    ).toEqual([
      { userId: B, shareBp: 9_000 },
      { userId: C, shareBp: 1_000 },
    ]);
    expect(reassignLead([], C)).toEqual([{ userId: C, shareBp: 10_000 }]);
  });
});
