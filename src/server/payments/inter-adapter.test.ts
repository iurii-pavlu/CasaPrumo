import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import cobActive from "./fixtures/cob-active.json";
import pixReceived from "./fixtures/pix-received.json";
import problem400 from "./fixtures/problem-400.json";
import token from "./fixtures/token.json";
import { PixError } from "./errors";
import {
  INTER_DEFAULT_BASE_URL,
  INTER_SCOPES,
  InterPixAdapter,
  type InterAdapterConfig,
} from "./inter-adapter";
import { createFakeInterBank, FIXTURE_PIX_KEY, FIXTURE_TXID } from "./testing";
import { createMtlsTransport, type HttpRequest, type HttpResponse } from "./transport";

const config: InterAdapterConfig = {
  clientId: "client-id-test",
  clientSecret: "client-secret-test-value",
  pixKey: FIXTURE_PIX_KEY,
  webhookSecret: "w".repeat(40),
};
const START = new Date("2026-12-15T17:20:00.000Z");
const charge = { txid: FIXTURE_TXID, amountCents: 45_000, expiresInSeconds: 86_400 };

/** A transport that answers from a queue and records what was sent. */
function scripted(...answers: HttpResponse[]) {
  const sent: HttpRequest[] = [];
  return {
    sent,
    transport: async (req: HttpRequest) => {
      sent.push(req);
      const next = answers.shift();
      if (!next) throw new Error(`unexpected request ${req.method} ${req.url}`);
      return next;
    },
  };
}
const ok = (body: unknown, status = 200): HttpResponse => ({ status, body: JSON.stringify(body) });
const tokenOk = ok(token);

async function errorOf(run: () => Promise<unknown>): Promise<PixError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof PixError) return error;
    throw error;
  }
  throw new Error("expected a PixError");
}

describe("InterPixAdapter: requests it builds", () => {
  it("gets a token with client credentials and the least scopes", async () => {
    const { sent, transport } = scripted(tokenOk, ok(cobActive, 201));
    await new InterPixAdapter(config, { transport, now: () => START }).createCharge(charge);
    const [tokenReq] = sent;
    expect(tokenReq.method).toBe("POST");
    expect(tokenReq.url).toBe(`${INTER_DEFAULT_BASE_URL}/oauth/v2/token`);
    expect(tokenReq.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(tokenReq.body))).toEqual({
      client_id: "client-id-test",
      client_secret: "client-secret-test-value",
      grant_type: "client_credentials",
      scope: INTER_SCOPES,
    });
  });

  it("creates the charge with PUT /cob/{txid} and the BCB body", async () => {
    const { sent, transport } = scripted(tokenOk, ok(cobActive, 201));
    await new InterPixAdapter(config, { transport, now: () => START }).createCharge({
      ...charge,
      payerMessage: "Casa Prumo, pedido #0148",
      debtor: { name: " Mariana Costa ", document: "12345678901" },
    });
    const put = sent[1];
    expect(put.method).toBe("PUT");
    expect(put.url).toBe(`${INTER_DEFAULT_BASE_URL}/pix/v2/cob/${FIXTURE_TXID}`);
    expect(put.headers).toEqual({
      Authorization: `Bearer ${token.access_token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(put.body!)).toEqual({
      calendario: { expiracao: 86_400 },
      valor: { original: "450.00" },
      chave: FIXTURE_PIX_KEY,
      devedor: { cpf: "12345678901", nome: "Mariana Costa" },
      solicitacaoPagador: "Casa Prumo, pedido #0148",
    });
    // The client secret travels only in the token request.
    expect(JSON.stringify(sent.slice(1))).not.toContain(config.clientSecret);
  });

  it("sends a CNPJ debtor as cnpj and the account header when configured", async () => {
    const { sent, transport } = scripted(tokenOk, ok(cobActive, 201));
    await new InterPixAdapter(
      { ...config, accountNumber: "12345678", baseUrl: "https://inter.example.test/" },
      { transport, now: () => START },
    ).createCharge({ ...charge, debtor: { name: "Loja", document: "12345678000190" } });
    expect(sent[1].url).toBe(`https://inter.example.test/pix/v2/cob/${FIXTURE_TXID}`);
    expect(sent[1].headers["x-conta-corrente"]).toBe("12345678");
    expect(JSON.parse(sent[1].body!).devedor).toEqual({ cnpj: "12345678000190", nome: "Loja" });
  });

  it("reads charges and received Pix with GET", async () => {
    const { sent, transport } = scripted(tokenOk, ok(cobActive), ok(pixReceived));
    const adapter = new InterPixAdapter(config, { transport, now: () => START });
    await adapter.getCharge(FIXTURE_TXID);
    await adapter.getReceivedPix(pixReceived.endToEndId);
    expect(sent.slice(1).map((r) => [r.method, r.url, r.body])).toEqual([
      ["GET", `${INTER_DEFAULT_BASE_URL}/pix/v2/cob/${FIXTURE_TXID}`, undefined],
      ["GET", `${INTER_DEFAULT_BASE_URL}/pix/v2/pix/${pixReceived.endToEndId}`, undefined],
    ]);
    expect(sent[1].headers["Content-Type"]).toBeUndefined();
  });

  it("withdraws a charge with PATCH /cob/{txid} and the receiver's status (B-27c)", async () => {
    const { sent, transport } = scripted(
      tokenOk,
      ok({ ...cobActive, status: "REMOVIDA_PELO_USUARIO_RECEBEDOR" }),
    );
    const cancelled = await new InterPixAdapter(config, { transport, now: () => START }).cancelCharge(
      FIXTURE_TXID,
    );
    expect(cancelled.state).toBe("cancelled");
    expect([sent[1].method, sent[1].url]).toEqual([
      "PATCH",
      `${INTER_DEFAULT_BASE_URL}/pix/v2/cob/${FIXTURE_TXID}`,
    ]);
    expect(JSON.parse(sent[1].body!)).toEqual({ status: "REMOVIDA_PELO_USUARIO_RECEBEDOR" });
  });

  it("a refused withdrawal of an active charge is an error, never a success (B-27c)", async () => {
    const { transport } = scripted(tokenOk, ok(problem400, 400), ok(cobActive));
    const error = await errorOf(() =>
      new InterPixAdapter(config, { transport, now: () => START }).cancelCharge(FIXTURE_TXID),
    );
    expect(error.code).toBe("PROVIDER_REJECTED");
  });

  it("refuses a non-https base URL", () => {
    expect(
      () => new InterPixAdapter({ ...config, baseUrl: "http://inter.example.test" }, scripted()),
    ).toThrow(expect.objectContaining({ code: "CONFIG_INVALID" }));
  });
});

describe("InterPixAdapter: token cache", () => {
  it("reuses the token until a minute before it expires", async () => {
    let now = START;
    const bank = createFakeInterBank({ now: () => now });
    const adapter = new InterPixAdapter(config, { transport: bank.transport, now: () => now });
    await adapter.createCharge(charge);
    await adapter.getCharge(FIXTURE_TXID);
    expect(bank.requests.filter((r) => r.url.endsWith("/oauth/v2/token"))).toHaveLength(1);
    now = new Date(START.getTime() + (3600 - 59) * 1000);
    await adapter.getCharge(FIXTURE_TXID);
    expect(bank.requests.filter((r) => r.url.endsWith("/oauth/v2/token"))).toHaveLength(2);
  });

  it("concurrent calls share one token request", async () => {
    const bank = createFakeInterBank({ now: () => START });
    const adapter = new InterPixAdapter(config, { transport: bank.transport, now: () => START });
    await adapter.createCharge(charge);
    const fresh = new InterPixAdapter(config, { transport: bank.transport, now: () => START });
    await Promise.all([
      fresh.getCharge(FIXTURE_TXID),
      fresh.getCharge(FIXTURE_TXID),
      fresh.getCharge(FIXTURE_TXID),
    ]);
    expect(bank.requests.filter((r) => r.url.endsWith("/oauth/v2/token"))).toHaveLength(2); // one per adapter
  });

  it("lists received Pix with the BCB query", async () => {
    const { sent, transport } = scripted(
      tokenOk,
      ok({ parametros: { paginacao: { paginaAtual: 1, quantidadeDePaginas: 3 } }, pix: [pixReceived] }),
    );
    const page = await new InterPixAdapter(config, { transport, now: () => START }).listReceivedPix(
      new Date("2026-12-14T17:00:00.000Z"),
      new Date("2026-12-15T17:00:00.000Z"),
      1,
    );
    const url = new URL(sent[1].url);
    expect(url.pathname).toBe("/pix/v2/pix");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      inicio: "2026-12-14T17:00:00.000Z",
      fim: "2026-12-15T17:00:00.000Z",
      "paginacao.paginaAtual": "1",
      "paginacao.itensPorPagina": "100",
    });
    expect([page.page, page.pageCount, page.payments[0].amountCents]).toEqual([1, 3, 45_000]);
  });

  it("leaves a malformed Pix out of a list and keeps the rest (B-47 S3)", async () => {
    const other = { ...pixReceived, endToEndId: pixReceived.endToEndId.replace(/.$/, "Z"), chave: undefined };
    const { transport } = scripted(
      tokenOk,
      ok({
        parametros: { paginacao: { paginaAtual: 0, quantidadeDePaginas: 1 } },
        pix: [{ ...pixReceived, valor: "1" }, other],
      }),
    );
    const page = await new InterPixAdapter(config, { transport }).listReceivedPix(
      START,
      new Date(START.getTime() + 1000),
    );
    expect(page.payments.map((p) => p.e2eId)).toEqual([other.endToEndId]);
    expect(page.unreadable).toEqual([{ ref: pixReceived.endToEndId, index: 0 }]);
  });

  it("refuses an answer that is not a Pix list", async () => {
    const { transport } = scripted(tokenOk, ok({ pix: [pixReceived] }));
    const error = await errorOf(() =>
      new InterPixAdapter(config, { transport }).listReceivedPix(START, new Date(START.getTime() + 1000)),
    );
    expect(error.code).toBe("PROVIDER_RESPONSE_INVALID");
  });

  it("renews the token once when the API answers 401", async () => {
    const { sent, transport } = scripted(tokenOk, ok({}, 401), tokenOk, ok(cobActive));
    const got = await new InterPixAdapter(config, { transport, now: () => START }).getCharge(FIXTURE_TXID);
    expect(got.state).toBe("active");
    expect(sent.map((r) => r.method)).toEqual(["POST", "GET", "POST", "GET"]);
  });
});

describe("InterPixAdapter: errors", () => {
  it("bad client credentials", async () => {
    const { transport } = scripted(ok({ title: "Unauthorized" }, 401));
    const error = await errorOf(() => new InterPixAdapter(config, { transport }).getCharge(FIXTURE_TXID));
    expect(error.code).toBe("PROVIDER_AUTH_FAILED");
    expect(error.message).not.toContain(config.clientSecret);
  });

  it.each([429, 500, 503])("bank answers %i: unavailable, worth retrying", async (status) => {
    const { transport } = scripted(tokenOk, { status, body: "<html>oops</html>" });
    const error = await errorOf(() => new InterPixAdapter(config, { transport }).getCharge(FIXTURE_TXID));
    expect([error.code, error.retryable, error.status]).toEqual(["PROVIDER_UNAVAILABLE", true, 503]);
  });

  it("a refused create: the bank's title only, never its body", async () => {
    const { transport } = scripted(
      tokenOk,
      ok(problem400, 400),
      ok({ title: "Cobrança não encontrada." }, 404),
    );
    const error = await errorOf(() => new InterPixAdapter(config, { transport }).createCharge(charge));
    expect(error.code).toBe("PROVIDER_REJECTED");
    expect(error.retryable).toBe(false);
    expect(error.details).toEqual({ status: 400, title: "Cobrança inválida." });
    expect(JSON.stringify(error.toBody())).not.toContain("violacoes");
  });

  it("a charge for another Pix key is refused", async () => {
    const { transport } = scripted(tokenOk, ok({ ...cobActive, chave: "other-key" }));
    const error = await errorOf(() => new InterPixAdapter(config, { transport }).getCharge(FIXTURE_TXID));
    expect(error.code).toBe("PROVIDER_RESPONSE_INVALID");
  });

  it.each([
    ["not JSON", { status: 200, body: "<html>" }],
    ["unknown status", ok({ ...cobActive, status: "NOVA" })],
    ["another txid", ok({ ...cobActive, txid: "B".repeat(26) })],
    ["amount without decimals", ok({ ...cobActive, valor: { original: "450" } })],
  ])("an unexpected charge answer: %s", async (_label, answer) => {
    const { transport } = scripted(tokenOk, answer);
    const error = await errorOf(() => new InterPixAdapter(config, { transport }).getCharge(FIXTURE_TXID));
    expect(error.code).toBe("PROVIDER_RESPONSE_INVALID");
  });

  it("a received Pix with another EndToEndId is refused", async () => {
    const { transport } = scripted(
      tokenOk,
      ok({ ...pixReceived, endToEndId: "E99999999202612151432Zz3Cd5Ef7Gh" }),
    );
    const error = await errorOf(() =>
      new InterPixAdapter(config, { transport }).getReceivedPix(pixReceived.endToEndId),
    );
    expect(error.code).toBe("PROVIDER_RESPONSE_INVALID");
  });

  it("a network failure reaches the caller as unavailable", async () => {
    const transport = async () => {
      throw new PixError("PROVIDER_UNAVAILABLE", "Banco Inter did not answer");
    };
    const error = await errorOf(() => new InterPixAdapter(config, { transport }).getCharge(FIXTURE_TXID));
    expect(error.retryable).toBe(true);
  });
});

describe("mTLS transport", () => {
  it("names the files, not their contents, when they cannot be read", () => {
    try {
      createMtlsTransport("/no/such/inter.crt", "/no/such/inter.key");
      expect.unreachable();
    } catch (error) {
      expect((error as PixError).code).toBe("CONFIG_INVALID");
      expect((error as PixError).details).toEqual({
        certPath: "/no/such/inter.crt",
        keyPath: "/no/such/inter.key",
      });
    }
  });

  it("sends only to https addresses", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inter-"));
    writeFileSync(join(dir, "c.crt"), "not a real certificate");
    writeFileSync(join(dir, "c.key"), "not a real key");
    const transport = createMtlsTransport(join(dir, "c.crt"), join(dir, "c.key"));
    await expect(
      transport({ method: "GET", url: "http://inter.example.test/x", headers: {} }),
    ).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });
});
