import { describe, expect, it } from "vitest";
import { maskDocument, maskPhone, maskText, maskValue, REMOVED, sanitizeText } from "./mask";

// docs/BACKEND.md §8.1: phones and CPF/CNPJ partly hidden in summary_ru and diff;
// passwords, tokens, keys and full card/bank data never logged. Invented data (LGPD).

describe("maskPhone", () => {
  it("keeps the country code and the last 4 digits", () => {
    expect(maskPhone("+5547999990000")).toBe("+55•••••••0000");
    expect(maskPhone("(47) 99999-1234")).toBe("•••••••1234");
  });
  it("hides short numbers entirely", () => expect(maskPhone("1234")).toBe("••••"));
});

describe("maskDocument", () => {
  it("shows only the middle of a CPF", () => expect(maskDocument("123.456.789-09")).toBe("•••.456.789-••"));
  it("shows only the ends of a CNPJ", () =>
    expect(maskDocument("12345678000190")).toBe("12.•••.•••/••••-90"));
  it("hides anything else", () => expect(maskDocument("1234567")).toBe("•••••••"));
});

describe("maskText", () => {
  it("masks phones, CPF and CNPJ inside a sentence", () => {
    const text = maskText(
      "Ana Ribeiro, +55 47 99999-0000, CPF 123.456.789-09, CNPJ 12.345.678/0001-90, tel (47) 98888-1111",
    );
    expect(text).not.toMatch(/99999|123\.456\.789-09|0001-90|98888/);
    expect(text).toContain("0000");
    expect(text).toContain("•••.456.789-••");
    expect(text).toContain("12.•••.•••/••••-90");
  });

  it("removes a card number that passes the Luhn check", () =>
    expect(maskText("cartão 4111 1111 1111 1111 recusado")).toBe(`cartão ${REMOVED} recusado`));

  it("leaves amounts, dates, order numbers and times alone", () => {
    const text = "Iurii изменил сумму сметы #0142 07/12 в 14:05: R$ 1.080 → R$ 1.180, 12 фото, 2026-12-15";
    expect(maskText(text)).toBe(text);
  });
});

describe("maskValue", () => {
  it("removes secrets by field name at any depth", () => {
    expect(
      maskValue({
        password: "hunter2-long",
        nested: { apiKey: "sk-123", token: "abc", totpSecret: "JBSWY3DP", backupCodes: ["1", "2"] },
        card_number: "4111111111111111",
        accessKeyId: "AKIA",
        authorization: "Bearer x",
      }),
    ).toEqual({
      password: REMOVED,
      nested: { apiKey: REMOVED, token: REMOVED, totpSecret: REMOVED, backupCodes: REMOVED },
      card_number: REMOVED,
      accessKeyId: REMOVED,
      authorization: REMOVED,
    });
  });

  it("masks phone and document fields whatever their format, in before/after too", () => {
    expect(
      maskValue({ phoneE164: { before: "+5547999990000", after: "+5547988881111" }, cpf: "12345678909" }),
    ).toEqual({ phoneE164: { before: "+55•••••••0000", after: "+55•••••••1111" }, cpf: "•••.456.789-••" });
  });

  it("keeps counts, money, flags, statuses and business keys", () => {
    const value = {
      whatsappClicks: 42,
      whatsapp_status: "opened",
      amountCents: 118_000,
      marketingConsent: true,
      metric_key: "cac",
      s3Key: "jobs/0147/after-1.webp",
      sessions: 310,
    };
    expect(maskValue(value)).toEqual(value);
  });

  it("returns plain JSON: dates as ISO text, no undefined", () =>
    expect(maskValue({ at: new Date("2026-12-15T15:00:00Z"), gone: undefined, big: BigInt(10) })).toEqual({
      at: "2026-12-15T15:00:00.000Z",
      big: "10",
    }));
});

describe("sanitizeText", () => {
  it("drops NUL and lone surrogates that PostgreSQL would refuse", () =>
    expect(sanitizeText("a\u0000b\ud800c")).toBe("ab�c"));
});
