import { describe, expect, it } from "vitest";
import { PixError } from "./errors";
import {
  assertChargeInput,
  centsToDecimal,
  chargeStateOf,
  decimalToCents,
  isValidE2eId,
  isValidTxid,
  maskPayerName,
  MAX_CHARGE_CENTS,
} from "./format";

const base = { txid: "A".repeat(26), amountCents: 45_000, expiresInSeconds: 3600 };

describe("txid and EndToEndId rules", () => {
  it("accepts 26 to 35 letters and digits only (invariant 3)", () => {
    expect(isValidTxid("a".repeat(25))).toBe(false);
    expect(isValidTxid("a".repeat(26))).toBe(true);
    expect(isValidTxid("Z9".repeat(17) + "x")).toBe(true);
    expect(isValidTxid("a".repeat(36))).toBe(false);
    expect(isValidTxid("CP0148ORDER0000000000000-001")).toBe(false);
    expect(isValidTxid(null)).toBe(false);
  });

  it("checks the EndToEndId shape", () => {
    expect(isValidE2eId("E99999999202612151432Ab3Cd5Ef7Gh")).toBe(true);
    expect(isValidE2eId("D99999999202612151432Ab3Cd5Ef7Gh")).toBe(false);
    expect(isValidE2eId("E9999999920261215143Ab3Cd5Ef7Gh")).toBe(false);
  });
});

describe("amounts in centavos", () => {
  it("formats centavos as the bank's decimal text", () => {
    expect(centsToDecimal(0)).toBe("0.00");
    expect(centsToDecimal(5)).toBe("0.05");
    expect(centsToDecimal(99)).toBe("0.99");
    expect(centsToDecimal(45_000)).toBe("450.00");
    expect(centsToDecimal(MAX_CHARGE_CENTS)).toBe("1000000.00");
    expect(() => centsToDecimal(1.5)).toThrow(PixError);
    expect(() => centsToDecimal(-1)).toThrow(PixError);
  });

  it("reads the bank's decimal text without floats", () => {
    expect(decimalToCents("450.00")).toBe(45_000);
    expect(decimalToCents("0.10")).toBe(10);
    expect(decimalToCents("80.50")).toBe(8_050);
    expect(decimalToCents("0.29")).toBe(29); // 0.29 * 100 is 28.999… as a float
    expect(decimalToCents("1.15")).toBe(115);
    expect(decimalToCents("01.00")).toBe(100); // BCB allows leading zeros: \d{1,10}\.\d{2}
    expect(decimalToCents("9999999999.99")).toBe(999_999_999_999);
    expect(decimalToCents("10000000000.00")).toBeNull();
    for (const bad of ["450", "450.5", "450.000", "-1.00", "1,00", " 1.00", "1e2.00", 450, null])
      expect(decimalToCents(bad)).toBeNull();
  });

  it("round-trips every centavo amount", () => {
    for (const cents of [1, 7, 10, 101, 12_345, 99_999_999])
      expect(decimalToCents(centsToDecimal(cents))).toBe(cents);
  });
});

describe("charge state", () => {
  it("maps BCB statuses to pix_charge_status", () => {
    expect(chargeStateOf("ATIVA")).toBe("active");
    expect(chargeStateOf("CONCLUIDA")).toBe("paid");
    expect(chargeStateOf("REMOVIDA_PELO_USUARIO_RECEBEDOR")).toBe("cancelled");
    expect(chargeStateOf("REMOVIDA_PELO_PSP")).toBe("expired");
    expect(chargeStateOf("OTHER")).toBeNull();
  });
});

describe("payer name", () => {
  it("keeps only the first name and the last initial", () => {
    expect(maskPayerName("MARIANA COSTA LIMA")).toBe("Mariana L.");
    expect(maskPayerName("  joão   da silva ")).toBe("João S.");
    expect(maskPayerName("ÉRICA")).toBe("Érica");
    expect(maskPayerName("")).toBeNull();
    expect(maskPayerName(undefined)).toBeNull();
  });
});

describe("charge input", () => {
  it("accepts a valid request", () => {
    expect(() =>
      assertChargeInput({
        ...base,
        payerMessage: "Pedido #0148",
        debtor: { name: "Ana", document: "12345678901" },
      }),
    ).not.toThrow();
  });

  it.each([
    ["zero amount", { amountCents: 0 }],
    ["fractional amount", { amountCents: 100.5 }],
    ["amount over the cap", { amountCents: MAX_CHARGE_CENTS + 1 }],
    ["expiry under a minute", { expiresInSeconds: 59 }],
    ["expiry over 7 days", { expiresInSeconds: 7 * 86_400 + 1 }],
    ["long payer message", { payerMessage: "x".repeat(141) }],
    ["debtor without a name", { debtor: { name: " ", document: "12345678901" } }],
    ["debtor with a 12-digit document", { debtor: { name: "Ana", document: "123456789012" } }],
  ])("refuses %s", (_label, change) => {
    try {
      assertChargeInput({ ...base, ...change });
      expect.unreachable();
    } catch (error) {
      expect((error as PixError).code).toBe("INVALID_INPUT");
    }
  });

  it("refuses a bad txid with its own code", () => {
    expect(() => assertChargeInput({ ...base, txid: "short" })).toThrow(
      expect.objectContaining({ code: "TXID_INVALID" }),
    );
  });
});
