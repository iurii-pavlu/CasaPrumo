import { describe, expect, it } from "vitest";
import {
  cutText,
  isSecretKey,
  maskDocument,
  maskPixKey,
  maskPhone,
  maskText,
  maskValue,
  REMOVED,
  sanitizeText,
} from "./mask";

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

describe("cutText", () => {
  it("never splits an emoji, so the stored text matches its hash", () => {
    const text = `${"a".repeat(1999)}😀b`;
    const cut = cutText(text, 2000);
    expect(cut).toBe("a".repeat(1999));
    expect(cut.isWellFormed()).toBe(true);
    expect(cutText(`${"a".repeat(1998)}😀b`, 2000)).toBe(`${"a".repeat(1998)}😀`);
  });
});

describe("maskText, more phone formats and secrets in text", () => {
  it.each([
    "+55 47 9 9999-0000",
    "5547999990000",
    "47999990000",
    "(47) 99999 0000",
    "047 99999-0000",
    "47.99999.0000",
  ])("masks the phone %s", (phone) => {
    const text = maskText(`ligar ${phone} hoje`);
    expect(text).toContain("0000");
    expect(text).not.toContain("9999");
  });

  it("masks the number in wa.me and api.whatsapp.com links", () => {
    expect(maskText("https://wa.me/5547999990000?text=oi")).toBe("https://wa.me/•••••••••0000?text=oi");
    expect(maskText("https://api.whatsapp.com/send?phone=5547999990000")).not.toContain("99999");
  });

  it("removes tokens and passwords from links, headers and JWTs", () => {
    const text = maskText(
      "GET https://api.example.com/x?token=abc123&page=2 postgres://app:s3cret@db/x " +
        "Bearer sk-live-xyz eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
    );
    expect(text).not.toMatch(/abc123|s3cret|sk-live-xyz|eyJhbGci/);
    expect(text).toContain("page=2");
  });

  it("masks a bare CPF or CNPJ only when its check digits are valid", () => {
    expect(maskText("cpf 12345678909")).toBe("cpf •••.456.789-••");
    expect(maskText("cnpj 11222333000181")).toBe("cnpj 11.•••.•••/••••-81");
    expect(maskText("protocolo 12345678901")).toBe("protocolo 12345678901");
  });

  it("leaves ids that contain digits and order numbers with a year alone", () => {
    const text =
      "txid ABC12345678909XYZ, OS 2026-0142, nota 2026-12-15, id 01934567-0000-7000-8000-123456789012";
    expect(maskText(text)).toBe(text);
  });
});

describe("field names", () => {
  it.each([
    "pass",
    "senha",
    "credentials",
    "jwt",
    "dsn",
    "connectionString",
    "conta",
    "agência",
    "branch_code",
    "card_expiry",
    "session_id",
    "x-amz-credential",
    "totp",
  ])("%s is a secret", (key) => expect(isSecretKey(key)).toBe(true));

  it.each([
    "tokens_in",
    "tokens_out",
    "max_tokens",
    "totp_enabled",
    "notPaid",
    "card_notes",
    "metric_key",
    "contato",
    "sessions",
  ])("%s is not a secret", (key) => expect(isSecretKey(key)).toBe(false));

  it("keeps flags, counts and file references next to sensitive names", () => {
    const value = {
      totpEnabled: true,
      passwordSet: false,
      tokens_in: 1200,
      max_tokens: 4096,
      whatsapp_clicks: 12_345_678,
      documentFileId: "0193b3c0-0000-7000-8000-000000000001",
      card_notes: "pago no balcão",
    };
    expect(maskValue(value)).toEqual(value);
  });

  it("masks Pix keys of every kind", () => {
    expect(maskValue({ pix_key: "ana.ribeiro@example.com" })).toEqual({ pix_key: "a•••@example.com" });
    expect(maskValue({ chavePix: "123.456.789-09" })).toEqual({ chavePix: "•••.456.789-••" });
    expect(maskPixKey("+5547999990000")).toBe("+55•••••••0000");
    expect(maskPixKey("7d9f0c2e-1b2a-4c3d-9e8f-0a1b2c3d4e5f")).toBe("••••4e5f");
  });

  it("masks wa_link fields by pattern, keeping the link", () =>
    expect(maskValue({ wa_link: "https://wa.me/5547999990000" })).toEqual({
      wa_link: "https://wa.me/•••••••••0000",
    }));
});

describe("e-mail addresses", () => {
  it("keep only the first letter and the domain, in text and in fields", () => {
    expect(maskText("Enviado para joana.silva+obra@gmail.com e ops@casaprumo.com.br")).toBe(
      "Enviado para j•••@gmail.com e o•••@casaprumo.com.br",
    );
    expect(maskValue({ email: { before: "ana@example.com", after: "ana.r@example.org" } })).toEqual({
      email: { before: "a•••@example.com", after: "a•••@example.org" },
    });
  });

  it("leave handles and package versions alone", () => {
    const text = "@casaprumo no Instagram, pacote @types/node@22";
    expect(maskText(text)).toBe(text);
  });
});
