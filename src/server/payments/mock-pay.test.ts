import { describe, expect, it } from "vitest";
import { isLocalAppUrl } from "@/lib/env";
import { mockBankForPay, parseAmount, parsePixPayArgs, sendMockWebhook } from "./mock-pay";

describe("npm run pix:pay (B-25a)", () => {
  it("reads amounts the way people type them, into centavos", () => {
    expect(parseAmount("120")).toBe(12_000);
    expect(parseAmount("120,5")).toBe(12_050);
    expect(parseAmount("120.50")).toBe(12_050);
    expect(parseAmount("R$ 1.234,56")).toBe(123_456);
    expect(parseAmount("0,01")).toBe(1);
    for (const bad of ["", "0", "-5", "12,345", "abc", "1e3", "12.3.4"]) expect(parseAmount(bad)).toBeNull();
  });

  it("takes an order number or --no-txid with an amount", () => {
    expect(parsePixPayArgs(["#0142"])).toEqual({
      orderNumber: 142,
      amountCents: null,
      payerName: null,
      webhook: true,
    });
    expect(parsePixPayArgs(["142", "--amount", "200", "--no-webhook", "--payer", "Joana Silva"])).toEqual({
      orderNumber: 142,
      amountCents: 20_000,
      payerName: "Joana Silva",
      webhook: false,
    });
    expect(parsePixPayArgs(["--no-txid", "--amount", "80"])).toMatchObject({
      orderNumber: null,
      amountCents: 8000,
    });
    expect(() => parsePixPayArgs([])).toThrow(/order number/);
    expect(() => parsePixPayArgs(["--no-txid"])).toThrow(/--amount/);
    expect(() => parsePixPayArgs(["142", "--no-txid"])).toThrow(/not both/);
    expect(() => parsePixPayArgs(["142", "--amount"])).toThrow(/needs a value/);
    expect(() => parsePixPayArgs(["142", "--amount", "lots"])).toThrow(/Not an amount/);
    expect(() => parsePixPayArgs(["142", "--force"])).toThrow(/Unknown/);
  });

  it("refuses to pay unless the mock is the bank, its folder is set and this is not production", () => {
    expect(() => mockBankForPay({ NODE_ENV: "production", INTER_MOCK_DIR: "x" })).toThrow(/production/);
    expect(() =>
      mockBankForPay({
        INTER_MOCK_DIR: "x",
        INTER_CLIENT_ID: "id",
        INTER_CLIENT_SECRET: "s",
        INTER_CERT_PATH: "c",
        INTER_KEY_PATH: "k",
        INTER_PIX_KEY: "p",
        INTER_WEBHOOK_SECRET: "test-webhook-secret-0123456789abcdef",
      }),
    ).toThrow(/stand-in bank/);
    expect(() => mockBankForPay({})).toThrow(/INTER_MOCK_DIR is empty/);
  });

  it("refuses on the server, where .env has no NODE_ENV but APP_BASE_URL is the public address", () => {
    expect(() =>
      mockBankForPay({ INTER_MOCK_DIR: "x", APP_BASE_URL: "https://painel.casaprumo.example" }),
    ).toThrow(/only pays an app on this PC/);
    for (const local of [
      undefined,
      "",
      "http://localhost:3000",
      "http://127.0.0.1:3000/",
      "http://[::1]:3000",
    ])
      expect(isLocalAppUrl(local)).toBe(true);
    for (const remote of [
      "https://casa-prumo.vercel.app",
      "http://localhost.example.com",
      "http://192.168.0.10:3000",
      "ftp://localhost",
      "not a url",
    ])
      expect(isLocalAppUrl(remote)).toBe(false);
  });

  it("posts the bank's webhook to the app's address with the secret in the path", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ code: "OK" }), { status: 200 });
    }) as typeof fetch;
    const sent = await sendMockWebhook("http://localhost:3000/", "s3cret_value", '{"pix":[]}', fakeFetch);
    expect(sent).toEqual({ status: 200, code: "OK", error: null });
    expect(calls[0].url).toBe("http://localhost:3000/api/webhooks/inter/s3cret_value/pix");
    expect(calls[0].init).toMatchObject({ method: "POST", body: '{"pix":[]}' });

    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await sendMockWebhook("http://localhost:3000", "s", "{}", down)).toEqual({
      status: null,
      code: null,
      error: "TypeError",
    });
  });
});
