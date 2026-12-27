import { describe, expect, it } from "vitest";
import { clashPickError, firstPick } from "./refund-clash-form";

const clash = {
  amountCents: 5_000,
  candidates: [
    { id: "pix", amountCents: 5_000, leftCents: 5_000, refundedOn: "2026-12-20", method: "pix" },
    { id: "cash", amountCents: 5_000, leftCents: 5_000, refundedOn: "2026-12-21", method: "cash" },
    { id: "part", amountCents: 10_000, leftCents: 4_000, refundedOn: "2026-12-22", method: "pix" },
  ],
};

describe("«Это мой возврат» (S1e-2c)", () => {
  it("takes a Pix refund with room for the bank's amount", () => {
    expect(clashPickError(clash, "pix", false)).toBeNull();
    expect(clashPickError(clash, null, false)).toBe("pick");
    expect(clashPickError(clash, "gone", false)).toBe("pick");
  });

  it("asks the owner to say a refund typed otherwise went back by Pix", () => {
    expect(clashPickError(clash, "cash", false)).toBe("wasPixNeeded");
    expect(clashPickError(clash, "cash", true)).toBeNull();
  });

  it("refuses a refund whose unmatched part is smaller than the bank's", () => {
    expect(clashPickError(clash, "part", false)).toBe("tooMuch");
  });

  it("starts on the one refund that fits exactly, or on none", () => {
    expect(firstPick(clash)).toBeNull();
    expect(firstPick({ ...clash, candidates: clash.candidates.slice(2) })).toBeNull();
    expect(firstPick({ amountCents: 4_000, candidates: clash.candidates })).toBe("part");
  });
});
