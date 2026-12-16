import { describe, expect, it } from "vitest";
import { attemptOf, ChargeError, pixRulesValue, pixViewOf, txidFor } from "./charges";
import { TXID_PATTERN } from "./format";

const ORDER = "01938a5e-7c2d-7b11-8f00-0123456789ab";

describe("attemptOf (B-23)", () => {
  it("reads back the attempt of this order's txid only", () => {
    expect(attemptOf(ORDER, txidFor(ORDER, 7))).toBe(7);
    expect(attemptOf(ORDER, txidFor("01938a5e-7c2d-7b11-8f00-0123456789ac", 7))).toBe(0);
    expect(attemptOf(ORDER, "x".repeat(35))).toBe(0);
  });
});

describe("txidFor (B-23, invariant 3)", () => {
  it("is the order id without dashes and a 3-digit attempt, in the bank format", () => {
    const txid = txidFor(ORDER, 1);
    expect(txid).toBe("01938a5e7c2d7b118f000123456789ab001");
    expect(txid).toHaveLength(35);
    expect(TXID_PATTERN.test(txid)).toBe(true);
    expect(txidFor(ORDER, 999).endsWith("999")).toBe(true);
    expect(txidFor(ORDER.toUpperCase(), 2)).toBe(txidFor(ORDER, 2));
  });

  it("gives each attempt of an order its own txid, and no two orders the same", () => {
    expect(txidFor(ORDER, 1)).not.toBe(txidFor(ORDER, 2));
    expect(txidFor(ORDER, 1)).not.toBe(txidFor("01938a5e-7c2d-7b11-8f00-0123456789ac", 1));
  });

  it("refuses an attempt outside 1–999 and a value that is not an order id", () => {
    expect(() => txidFor(ORDER, 0)).toThrow(ChargeError);
    expect(() => txidFor(ORDER, 1000)).toThrow(ChargeError);
    expect(() => txidFor(ORDER, 1.5)).toThrow(ChargeError);
    expect(() => txidFor("not-an-order", 1)).toThrow();
  });
});

describe("pixViewOf", () => {
  const now = new Date("2026-12-16T15:00:00Z");
  const row = {
    status: "active" as const,
    amountCents: 45_000,
    qrPayload: "MOCK.PIX/v1/x/450.00",
    expiresAt: new Date("2026-12-16T16:00:00Z"),
    provider: "mock" as const,
  };

  it("shows an active charge with its QR, and marks the mock as test mode", () => {
    expect(pixViewOf(row, now)).toEqual({
      state: "active",
      amountCents: 45_000,
      qrPayload: row.qrPayload,
      expiresAt: "2026-12-16T16:00:00.000Z",
      testMode: true,
    });
    expect(pixViewOf({ ...row, provider: "inter" }, now)).toMatchObject({ testMode: false });
  });

  it("never shows a QR past its time", () => {
    expect(pixViewOf(row, new Date("2026-12-16T16:00:00Z"))).toEqual({
      state: "expired",
      amountCents: 45_000,
      testMode: true,
    });
    expect(pixViewOf({ ...row, status: "expired" }, now)?.state).toBe("expired");
  });

  it("reads a paid charge as waiting for the booking, and a cancelled one as none", () => {
    expect(pixViewOf({ ...row, status: "paid" }, now)?.state).toBe("confirming");
    expect(pixViewOf({ ...row, status: "cancelled" }, now)).toBeNull();
  });
});

describe("pix.rules", () => {
  it("takes 5 minutes to 7 days, every field required", () => {
    expect(pixRulesValue.safeParse({ chargeExpiresMinutes: 60 }).success).toBe(true);
    expect(pixRulesValue.safeParse({ chargeExpiresMinutes: 4 }).success).toBe(false);
    expect(pixRulesValue.safeParse({ chargeExpiresMinutes: 10_081 }).success).toBe(false);
    expect(pixRulesValue.safeParse({}).success).toBe(false);
    expect(pixRulesValue.safeParse({ chargeExpiresMinutes: 60, extra: 1 }).success).toBe(false);
  });
});
