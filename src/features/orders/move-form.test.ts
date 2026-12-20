import { describe, expect, it } from "vitest";
import { overrideReasonError, parseMove } from "./move-form";

describe("pipeline move form (B-14)", () => {
  it("takes known columns, a refusal reason for lost and a trimmed override reason for paid", () => {
    expect(parseMove({ from: "new_lead", to: "quote_sent" })).toEqual({
      ok: true,
      value: { from: "new_lead", to: "quote_sent", refusalReason: null, overrideReason: null },
    });
    expect(parseMove({ from: "quote_sent", to: "lost", refusalReason: "no_reply" })).toMatchObject({
      ok: true,
      value: { refusalReason: "no_reply" },
    });
    expect(
      parseMove({ from: "job_scheduled", to: "paid", overrideReason: "  Pago em dinheiro " }),
    ).toMatchObject({ ok: true, value: { overrideReason: "Pago em dinheiro" } });
    // A refusal reason only counts for lost; a paid mark may come without one (payments cover it).
    expect(parseMove({ from: "new_lead", to: "quote_sent", refusalReason: "no_reply" })).toMatchObject({
      ok: true,
      value: { refusalReason: null },
    });
    expect(parseMove({ from: "job_scheduled", to: "paid" })).toMatchObject({
      ok: true,
      value: { overrideReason: null },
    });
  });

  it("refuses unknown columns, a lost order without a reason and a reason too short or too long", () => {
    expect(parseMove({ from: "new_lead", to: "awaiting_payment" })).toEqual({
      ok: false,
      errors: { status: "unknown" },
    });
    expect(parseMove({ from: "quote_sent", to: "lost", refusalReason: "cheap" })).toEqual({
      ok: false,
      errors: { refusalReason: "required" },
    });
    expect(parseMove({ from: "job_scheduled", to: "paid", overrideReason: " ok " })).toEqual({
      ok: false,
      errors: { overrideReason: "short" },
    });
    expect(overrideReasonError("x".repeat(301))).toBe("long");
    expect(overrideReasonError("x".repeat(300))).toBeUndefined();
  });
});
