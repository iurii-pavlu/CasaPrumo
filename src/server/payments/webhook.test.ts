import { describe, expect, it } from "vitest";
import duplicate from "./fixtures/webhook-duplicate.json";
import paid from "./fixtures/webhook-paid.json";
import partial from "./fixtures/webhook-partial.json";
import refund from "./fixtures/webhook-refund.json";
import unknownTxid from "./fixtures/webhook-unknown-txid.json";
import { PixError } from "./errors";
import {
  checkWebhookDelivery,
  MAX_WEBHOOK_BYTES,
  parseReceivedPix,
  parseWebhookBody,
  webhookSecretMatches,
} from "./webhook";

const SECRET = "s3cr3t-webhook-path-segment-0123456789";
const entry = paid.pix[0];
const body = (pix: unknown[]) => JSON.stringify({ pix });

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof PixError) return error.code;
    throw error;
  }
  return undefined;
}

describe("webhook shared secret", () => {
  it("matches only the configured secret", () => {
    expect(webhookSecretMatches(SECRET, SECRET)).toBe(true);
    expect(webhookSecretMatches(SECRET, SECRET + "x")).toBe(false);
    expect(webhookSecretMatches(SECRET, "")).toBe(false);
    expect(webhookSecretMatches(SECRET, null)).toBe(false);
  });

  it("fails closed when no secret, or a short one, is configured", () => {
    expect(webhookSecretMatches("", "")).toBe(false);
    expect(webhookSecretMatches(undefined, "anything")).toBe(false);
    expect(webhookSecretMatches("short", "short")).toBe(false);
    const withSlash = "a".repeat(32) + "/pix";
    expect(webhookSecretMatches(withSlash, withSlash)).toBe(false);
  });

  it("requires the proxy's client-certificate check when asked", () => {
    const delivery = { body: JSON.stringify(paid), providedSecret: SECRET, clientCertVerified: false };
    expect(codeOf(() => checkWebhookDelivery(SECRET, delivery, true))).toBe("WEBHOOK_UNAUTHORIZED");
    expect(checkWebhookDelivery(SECRET, delivery, false).payments).toHaveLength(1);
  });

  it("checks the secret before reading the body", () => {
    expect(
      codeOf(() =>
        checkWebhookDelivery(
          SECRET,
          { body: "not json", providedSecret: "wrong", clientCertVerified: true },
          true,
        ),
      ),
    ).toBe("WEBHOOK_UNAUTHORIZED");
    expect(
      codeOf(() =>
        checkWebhookDelivery(
          SECRET,
          { body: "not json", providedSecret: SECRET, clientCertVerified: true },
          true,
        ),
      ),
    ).toBe("WEBHOOK_INVALID");
  });
});

describe("webhook body: recorded payloads", () => {
  it("paid: one Pix in centavos with the payer's name masked", () => {
    const batch = parseWebhookBody(JSON.stringify(paid));
    expect(batch.duplicatesDropped).toBe(0);
    expect(batch.payments).toEqual([
      {
        e2eId: "E99999999202612151432Ab3Cd5Ef7Gh",
        txid: "CP0148ORDER00000000000000001",
        amountCents: 45_000,
        paidAt: new Date("2026-12-15T17:32:10.512Z"),
        pixKey: "2b7c4f0e-9a1d-4c3b-8e2f-6d5a4b3c2d1e",
        payerInfo: "Instalação #0148",
        payerNameMasked: "Mariana L.",
        refunds: [],
      },
    ]);
  });

  it("duplicate: a repeat inside one delivery is dropped", () => {
    const batch = parseWebhookBody(JSON.stringify(duplicate));
    expect(batch.payments).toHaveLength(1);
    expect(batch.duplicatesDropped).toBe(1);
  });

  it("duplicate carrying a refund: the refund is kept, not dropped as a repeat", () => {
    const withRefund = refund.pix[0];
    const batch = parseWebhookBody(body([entry, withRefund]));
    expect(batch.payments).toHaveLength(1);
    expect(batch.duplicatesDropped).toBe(0);
    expect(batch.payments[0].refunds).toEqual([
      { id: "DEV0148A1", amountCents: 45_000, status: "DEVOLVIDO" },
    ]);
    // A later copy moves the refund's status on; the later status wins.
    const processing = {
      ...withRefund,
      devolucoes: [{ ...withRefund.devolucoes[0], status: "EM_PROCESSAMENTO" }],
    };
    expect(parseWebhookBody(body([processing, withRefund])).payments[0].refunds[0].status).toBe("DEVOLVIDO");
    expect(parseWebhookBody(body([withRefund, withRefund])).duplicatesDropped).toBe(1);
  });

  it("refund time: the bank's settlement time, else its request time; none when absent or unreadable (S1d)", () => {
    const at = (horario: unknown) =>
      parseWebhookBody(
        body([{ ...entry, devolucoes: [{ id: "D1", valor: "1.00", status: "DEVOLVIDO", horario }] }]),
      ).payments[0].refunds[0].refundedAt;
    expect(at({ solicitacao: "2026-12-16T10:00:00.000Z", liquidacao: "2026-12-16T10:00:05.250Z" })).toEqual(
      new Date("2026-12-16T10:00:05.250Z"),
    );
    expect(at({ solicitacao: "2026-12-16T07:00:00-03:00" })).toEqual(new Date("2026-12-16T10:00:00.000Z"));
    expect(at(undefined)).toBeUndefined();
    expect(at({ liquidacao: "16/12/2026 10:00" })).toBeUndefined();
    expect(at("2026-12-16T10:00:00Z")).toBeUndefined();
  });

  it("a devolução the bank did not make does not count against the Pix (B-42 review of S1d)", () => {
    const whole = (id: string, status: string) => ({ id, valor: entry.valor, status });
    const one = parseWebhookBody(
      body([{ ...entry, devolucoes: [whole("D1", "NAO_REALIZADO"), whole("D2", "DEVOLVIDO")] }]),
    );
    expect(one.payments[0].refunds.map((r) => r.status)).toEqual(["NAO_REALIZADO", "DEVOLVIDO"]);
    const two = parseWebhookBody(
      body([
        { ...entry, devolucoes: [whole("D1", "NAO_REALIZADO")] },
        { ...entry, devolucoes: [whole("D2", "DEVOLVIDO")] },
      ]),
    );
    expect(two.payments[0].refunds.map((r) => r.id)).toEqual(["D1", "D2"]);
  });

  it("duplicate across deliveries: parsing is stateless, B-24 dedupes by e2e_id (invariant 4)", () => {
    const first = parseWebhookBody(JSON.stringify(paid)).payments[0];
    const again = parseWebhookBody(JSON.stringify(paid)).payments[0];
    expect(again.e2eId).toBe(first.e2eId);
  });

  it("unknown txid: kept for matching; a Pix with no txid has txid null", () => {
    const { payments } = parseWebhookBody(JSON.stringify(unknownTxid));
    expect(payments.map((p) => [p.txid, p.amountCents])).toEqual([
      ["CP9999UNKNOWN0000000000000099", 12_000],
      [null, 8_050],
    ]);
    expect(payments[1].paidAt.toISOString()).toBe("2026-12-15T21:12:41.003Z");
    expect(payments[1].payerNameMasked).toBeNull();
  });

  it("partial: the amount paid, not the charge's", () => {
    expect(parseWebhookBody(JSON.stringify(partial)).payments[0].amountCents).toBe(20_000);
  });

  it("refund: the refund is reported with the original EndToEndId", () => {
    const [pix] = parseWebhookBody(JSON.stringify(refund)).payments;
    expect(pix.e2eId).toBe(entry.endToEndId);
    expect(pix.refunds).toEqual([{ id: "DEV0148A1", amountCents: 45_000, status: "DEVOLVIDO" }]);
  });
});

describe("webhook body: refused", () => {
  it.each([
    ["empty", ""],
    ["not JSON", "{pix"],
    ["no pix list", JSON.stringify({ foo: [] })],
    ["empty pix list", body([])],
    ["bad EndToEndId", body([{ ...entry, endToEndId: "E123" }])],
    ["amount without decimals", body([{ ...entry, valor: "450" }])],
    ["amount with one decimal", body([{ ...entry, valor: "450.5" }])],
    ["negative amount", body([{ ...entry, valor: "-1.00" }])],
    ["zero amount", body([{ ...entry, valor: "0.00" }])],
    ["amount as a number", body([{ ...entry, valor: 450 }])],
    ["bad time", body([{ ...entry, horario: "15/12/2026 14:32" }])],
    ["same EndToEndId with another amount", body([entry, { ...entry, valor: "1.00" }])],
    ["bad refund amount", body([{ ...entry, devolucoes: [{ id: "D1", valor: "x", status: "DEVOLVIDO" }] }])],
    [
      "refunds over the amount paid",
      body([
        {
          ...entry,
          devolucoes: [
            { id: "D1", valor: "400.00", status: "DEVOLVIDO" },
            { id: "D2", valor: "50.01", status: "DEVOLVIDO" },
          ],
        },
      ]),
    ],
    [
      "refund id repeated",
      body([
        {
          ...entry,
          devolucoes: [
            { id: "D1", valor: "1.00", status: "DEVOLVIDO" },
            { id: "D1", valor: "1.00", status: "DEVOLVIDO" },
          ],
        },
      ]),
    ],
    [
      "same refund twice with different amounts",
      body([
        { ...entry, devolucoes: [{ id: "D1", valor: "1.00", status: "DEVOLVIDO" }] },
        { ...entry, devolucoes: [{ id: "D1", valor: "2.00", status: "DEVOLVIDO" }] },
      ]),
    ],
  ])("%s", (_label, text) => {
    expect(codeOf(() => parseWebhookBody(text))).toBe("WEBHOOK_INVALID");
  });

  it("a body over the size limit", () => {
    const big = body([{ ...entry, infoPagador: "x" }]).replace('"x"', `"${"x".repeat(MAX_WEBHOOK_BYTES)}"`);
    expect(codeOf(() => parseWebhookBody(big))).toBe("WEBHOOK_INVALID");
  });

  it("does not echo the body in the error", () => {
    try {
      parseWebhookBody(body([{ ...entry, endToEndId: "E123", infoPagador: "segredo do pagador" }]));
      expect.unreachable();
    } catch (error) {
      expect(JSON.stringify((error as PixError).toBody())).not.toContain("segredo");
    }
  });
});

describe("webhook body: tolerated", () => {
  it("a txid outside the charge format becomes null (static QR, Pix to the key)", () => {
    const { payments } = parseWebhookBody(body([{ ...entry, txid: "***" }]));
    expect(payments[0].txid).toBeNull();
  });

  it("unknown extra fields are ignored", () => {
    const { payments } = parseWebhookBody(
      body([{ ...entry, componentesValor: { original: { valor: "450.00" } } }]),
    );
    expect(payments[0].amountCents).toBe(45_000);
  });
});

describe("webhook body: one unreadable entry (B-47 S3)", () => {
  it("needs only EndToEndId, amount and time: no key, odd payer fields and long texts are fine", () => {
    const noKey: Record<string, unknown> = { ...entry };
    delete noKey.chave;
    const odd = {
      ...noKey,
      txid: 12,
      infoPagador: "x".repeat(500),
      pagador: { nome: `${"A".repeat(300)} Silva`, cpf: 1 },
    };
    const batch = parseWebhookBody(body([odd]));
    expect(batch.unreadable).toEqual([]);
    const [pix] = batch.payments;
    expect(pix).toMatchObject({ e2eId: entry.endToEndId, amountCents: 45_000, pixKey: null, txid: null });
    expect(pix.payerInfo).toHaveLength(140);
    expect(pix.payerNameMasked).toBe(`A${"a".repeat(79)}`);
    expect(parseWebhookBody(body([{ ...entry, chave: "", pagador: "Joana" }])).payments[0]).toMatchObject({
      pixKey: null,
      payerNameMasked: null,
    });
  });

  it("drops NUL characters and broken surrogates the database would refuse, and a time outside the Pix years", () => {
    const [pix] = parseWebhookBody(
      body([
        {
          ...entry,
          chave: "chave\u0000",
          infoPagador: "obrigado\u0000\uD800",
          pagador: { nome: "JO\u0000ANA SILVA" },
          devolucoes: [{ id: "D1\u0000", valor: "1.00", status: "DEVOLVIDO\u0000" }],
        },
      ]),
    ).payments;
    expect(pix).toMatchObject({ pixKey: "chave", payerInfo: "obrigado\uFFFD", payerNameMasked: "Joana S." });
    expect(pix!.refunds).toEqual([{ id: "D1", amountCents: 100, status: "DEVOLVIDO" }]);
    const year0 = parseWebhookBody(body([{ ...entry, horario: "0000-01-01T00:00:00Z" }, entry]));
    expect(year0.unreadable).toEqual([{ ref: entry.endToEndId, index: 0 }]);
    expect(year0.payments).toHaveLength(1);
  });

  it("leaves the unreadable entry out and books the rest", () => {
    const second = { ...entry, endToEndId: entry.endToEndId.replace(/.$/, "Z"), valor: "10.00" };
    const batch = parseWebhookBody(
      body([{ ...entry, valor: "450" }, second, { endToEndId: "E1", valor: "1.00" }, "text"]),
    );
    expect(batch.payments.map((p) => p.amountCents)).toEqual([1_000]);
    // A readable EndToEndId names the record; otherwise a fingerprint does, the same every time.
    expect(batch.unreadable).toEqual([
      { ref: entry.endToEndId, index: 0 },
      { ref: expect.stringMatching(/^raw:[0-9a-f]{16}$/), index: 2 },
      { ref: expect.stringMatching(/^raw:[0-9a-f]{16}$/), index: 3 },
    ]);
    const again = parseWebhookBody(body([second, { endToEndId: "E1", valor: "1.00" }]));
    expect(again.unreadable?.[0].ref).toBe(batch.unreadable?.[1].ref);
  });

  it("leaves out an entry whose refund cannot be read, never books it as unrefunded", () => {
    const second = { ...entry, endToEndId: entry.endToEndId.replace(/.$/, "Z") };
    const batch = parseWebhookBody(
      body([{ ...entry, devolucoes: [{ id: "D1", valor: "x", status: "DEVOLVIDO" }] }, second]),
    );
    expect(batch.payments.map((p) => p.e2eId)).toEqual([second.endToEndId]);
    expect(batch.unreadable).toEqual([{ ref: entry.endToEndId, index: 0 }]);
  });
});

describe("single received Pix", () => {
  it("reads a GET /pix/{e2eid} answer and refuses anything else", () => {
    expect(parseReceivedPix(entry)?.amountCents).toBe(45_000);
    expect(parseReceivedPix({ ...entry, valor: "1" })).toBeNull();
    expect(parseReceivedPix("text")).toBeNull();
  });
});
