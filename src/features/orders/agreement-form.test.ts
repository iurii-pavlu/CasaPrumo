import { describe, expect, it } from "vitest";
import {
  parseAgreement,
  parseTeam,
  parseVisit,
  saoPauloDay,
  shareLabel,
  visitLabel,
  type AgreementDraft,
} from "./agreement-form";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
// 22/12/2026 23:30 in São Paulo = 23/12 02:30 UTC.
const NOW = new Date("2026-12-23T02:30:00Z");

const draft = (over: Partial<AgreementDraft> = {}): AgreementDraft => ({
  quoteId: null,
  amountCents: 45_000,
  team: [{ userId: A, shareBp: 10_000 }],
  visitDate: "2026-12-23",
  visitTime: "09:00",
  ...over,
});

describe("agreement form (B1a)", () => {
  it("takes the São Paulo day, not the UTC one", () => {
    expect(saoPauloDay(NOW)).toBe("2026-12-22");
    expect(visitLabel(new Date("2026-12-23T12:00:00Z"))).toBe("23/12 09:00");
  });

  it("the sent quote's total needs no reason; any other amount, or no quote, needs one", () => {
    expect(parseAgreement(draft(), 45_000, NOW)).toMatchObject({ ok: true, value: { amountReason: null } });
    expect(parseAgreement(draft(), 50_000, NOW)).toEqual({ ok: false, errors: { amountReason: "required" } });
    expect(parseAgreement(draft(), null, NOW)).toEqual({ ok: false, errors: { amountReason: "required" } });
    expect(parseAgreement(draft({ amountReason: "ok" }), null, NOW)).toEqual({
      ok: false,
      errors: { amountReason: "short" },
    });
    expect(parseAgreement(draft({ amountReason: "x".repeat(301) }), null, NOW)).toEqual({
      ok: false,
      errors: { amountReason: "long" },
    });
    expect(parseAgreement(draft({ amountReason: "  Desconto combinado  " }), 50_000, NOW)).toMatchObject({
      ok: true,
      value: { amountReason: "Desconto combinado" },
    });
  });

  it("refuses amounts that are not whole centavos within the cap", () => {
    for (const amountCents of [0, -1, 1.5, Number.NaN])
      expect(parseAgreement(draft({ amountCents }), amountCents, NOW)).toMatchObject({
        ok: false,
        errors: { amount: "invalid" },
      });
    expect(parseAgreement(draft({ amountCents: 100_000_001 }), 100_000_001, NOW)).toMatchObject({
      ok: false,
      errors: { amount: "too_big" },
    });
  });

  it("the shares add up to exactly 100 %, each person once", () => {
    expect(parseTeam([])).toEqual({ ok: false, error: "empty" });
    expect(parseTeam([{ userId: A, shareBp: 6_000 }])).toEqual({ ok: false, error: "total" });
    expect(
      parseTeam([
        { userId: A, shareBp: 5_000 },
        { userId: A.toUpperCase(), shareBp: 5_000 },
      ]),
    ).toEqual({ ok: false, error: "duplicate" });
    expect(parseTeam([{ userId: "not-a-person", shareBp: 10_000 }])).toEqual({ ok: false, error: "share" });
    expect(
      parseTeam([
        { userId: A, shareBp: 0 },
        { userId: B, shareBp: 10_000 },
      ]),
    ).toEqual({ ok: false, error: "share" });
    expect(
      parseTeam(
        Array.from({ length: 6 }, (_, i) => ({ userId: A.replace("1111-4", `111${i}-4`), shareBp: 1 })),
      ),
    ).toEqual({ ok: false, error: "too_many" });
    expect(
      parseTeam([
        { userId: A, shareBp: 6_000 },
        { userId: B, shareBp: 4_000 },
      ]),
    ).toEqual({
      ok: true,
      value: [
        { userId: A, shareBp: 6_000 },
        { userId: B, shareBp: 4_000 },
      ],
    });
  });

  it("the visit is a real São Paulo day and time, not before today", () => {
    expect(parseVisit({ visitDate: "2026-12-22", visitTime: "08:00" }, NOW)).toEqual({
      ok: true,
      value: { at: new Date("2026-12-22T11:00:00Z"), plannedMinutes: null },
    });
    expect(parseVisit({ visitDate: "2026-12-21", visitTime: "08:00" }, NOW)).toEqual({
      ok: false,
      errors: { visitDate: "past" },
    });
    expect(parseVisit({ visitDate: "2026-02-30", visitTime: "24:00", plannedMinutes: 5 }, NOW)).toEqual({
      ok: false,
      errors: { visitDate: "invalid", visitTime: "invalid", plannedMinutes: "invalid" },
    });
    expect(
      parseVisit({ visitDate: "2026-12-24", visitTime: "14:30", plannedMinutes: 90 }, NOW),
    ).toMatchObject({
      ok: true,
      value: { plannedMinutes: 90 },
    });
  });

  it("names shares the Brazilian way", () => {
    expect(shareLabel(6_000)).toBe("60 %");
    expect(shareLabel(3_333)).toBe("33,33 %");
  });
});
