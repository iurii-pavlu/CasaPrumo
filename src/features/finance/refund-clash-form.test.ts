import { describe, expect, it } from "vitest";
import { clashDoubles, clashParts, clashPickError, firstPick } from "./refund-clash-form";

const clash = {
  amountCents: 5_000,
  candidates: [
    { id: "pix", amountCents: 5_000, leftCents: 5_000, refundedOn: "2026-12-20", method: "pix" },
    { id: "cash", amountCents: 5_000, leftCents: 5_000, refundedOn: "2026-12-21", method: "cash" },
    { id: "part", amountCents: 10_000, leftCents: 4_000, refundedOn: "2026-12-22", method: "pix" },
  ],
};

/** Two typed refunds the bank returned as one sum of R$ 50,00. */
const sum = {
  amountCents: 5_000,
  candidates: [
    { id: "a", amountCents: 2_000, leftCents: 2_000, refundedOn: "2026-12-20", method: "pix" },
    { id: "b", amountCents: 3_000, leftCents: 3_000, refundedOn: "2026-12-21", method: "pix" },
  ],
};

describe("«Это мой возврат» (S1e-2c)", () => {
  it("takes a Pix refund with room for the bank's amount", () => {
    expect(clashPickError(clash, ["pix"], false, false)).toBeNull();
    expect(clashPickError(clash, [], false, false)).toBe("pick");
    expect(clashPickError(clash, ["gone"], false, false)).toBe("pick");
  });

  it("asks the owner to say a refund typed otherwise went back by Pix", () => {
    expect(clashPickError(clash, ["cash"], false, false)).toBe("wasPixNeeded");
    expect(clashPickError(clash, ["cash"], true, false)).toBeNull();
  });

  it("starts on the one refund that fits exactly, or on none", () => {
    expect(firstPick(clash)).toEqual([]);
    expect(firstPick({ ...clash, candidates: clash.candidates.slice(2) })).toEqual([]);
    expect(firstPick({ amountCents: 4_000, candidates: clash.candidates })).toEqual(["part"]);
  });
});

describe("several typed refunds and the rest (S1e-2h)", () => {
  it("matches typed refunds the bank returned as one sum, oldest first, and starts on them", () => {
    expect(firstPick(sum)).toEqual(["a", "b"]);
    expect(clashParts(sum, ["b", "a"])).toEqual({
      parts: [
        { candidate: sum.candidates[0], takeCents: 2_000 },
        { candidate: sum.candidates[1], takeCents: 3_000 },
      ],
      restCents: 0,
    });
    expect(clashPickError(sum, ["a", "b"], false, false)).toBeNull();
  });

  it("needs the owner's word for a rest that no typed refund covers", () => {
    expect(clashParts(sum, ["a"]).restCents).toBe(3_000);
    expect(clashPickError(sum, ["a"], false, false)).toBe("short");
    expect(clashPickError(sum, ["a"], false, true)).toBeNull();
    // A part of a typed refund too small for the bank's: the rest is other money.
    expect(clashPickError(clash, ["part"], false, false)).toBe("short");
    expect(clashPickError(clash, ["part"], false, true)).toBeNull();
  });

  it("refuses a typed refund that the others already cover", () => {
    expect(clashPickError(clash, ["pix", "part"], false, false)).toBe("notNeeded");
  });

  it("warns about counting twice, also when no single typed refund is enough", () => {
    expect(clashDoubles(clash)).toEqual({
      singles: [clash.candidates[0], clash.candidates[1]],
      together: null,
    });
    expect(clashDoubles(sum)).toEqual({ singles: [], together: { totalCents: 5_000, count: 2 } });
    expect(clashDoubles({ amountCents: 5_000, candidates: [] })).toEqual({ singles: [], together: null });
  });
});
