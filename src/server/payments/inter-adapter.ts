/**
 * Banco Inter adapter (B-22): the BCB API Pix as Banco Inter serves it, over
 * mTLS with OAuth 2 client credentials. Every request is built here and sent
 * through an `HttpTransport`; contract tests replay recorded answers, so no
 * test reaches the bank. First real use: B-25b, on the server.
 *
 * Endpoints (Banco Inter "API Pix v2"; base URL and scopes to be confirmed
 * against the account's API portal at B-25b):
 * - token: `POST {base}/oauth/v2/token` (form: client_id, client_secret,
 *   grant_type=client_credentials, scope)
 * - charge: `PUT {base}/pix/v2/cob/{txid}`, `GET {base}/pix/v2/cob/{txid}`,
 *   `PATCH {base}/pix/v2/cob/{txid}` (withdraw an active charge, B-27c)
 * - received Pix: `GET {base}/pix/v2/pix/{e2eid}`, `GET {base}/pix/v2/pix?inicio&fim&paginacao.*`
 * Header `x-conta-corrente` only when INTER_ACCOUNT_NUMBER is set (accounts
 * with more than one current account).
 */
import { z } from "zod";
import { PixError } from "./errors";
import {
  assertChargeInput,
  assertE2eId,
  assertListWindow,
  assertTxid,
  centsToDecimal,
  chargeStateOf,
  decimalToCents,
} from "./format";
import type { HttpRequest, HttpResponse, HttpTransport } from "./transport";
import type {
  CreatePixChargeInput,
  PixCharge,
  PixProvider,
  PixWebhookBatch,
  PixWebhookDelivery,
  ReceivedPix,
  ReceivedPixPage,
} from "./types";
import { checkWebhookDelivery, parseReceivedPix, parseReceivedPixList } from "./webhook";

export const INTER_DEFAULT_BASE_URL = "https://cdpj.partners.bancointer.com.br";
/** Least scopes the panel needs: create and read charges, read received Pix. */
export const INTER_SCOPES = "cob.write cob.read pix.read";
/** Received Pix per page of `GET /pix`. */
export const LIST_PAGE_SIZE = 100;
/** A token is renewed this long before the bank says it expires. */
const TOKEN_MARGIN_MS = 60_000;

export interface InterAdapterConfig {
  clientId: string;
  clientSecret: string;
  /** The account's Pix key that receives every charge. */
  pixKey: string;
  webhookSecret: string;
  baseUrl?: string;
  accountNumber?: string;
}

export interface InterAdapterDeps {
  transport: HttpTransport;
  /** Clock for the token cache; tests pass a fixed one. */
  now?: () => Date;
}

const cobSchema = z.object({
  txid: z.string(),
  status: z.string(),
  revisao: z.number().int().nonnegative(),
  calendario: z.object({ criacao: z.string(), expiracao: z.number().int().positive() }),
  valor: z.object({ original: z.string() }),
  chave: z.string(),
  pixCopiaECola: z.string().min(1).max(512),
});

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});

export class InterPixAdapter implements PixProvider {
  readonly name = "inter" as const;
  private readonly config: Required<Omit<InterAdapterConfig, "accountNumber">> & { accountNumber?: string };
  private readonly transport: HttpTransport;
  private readonly now: () => Date;
  private token: { value: string; expiresAt: number } | null = null;
  /** The token request in flight, shared by concurrent calls (one request, not one per call). */
  private tokenRequest: Promise<string> | null = null;

  constructor(config: InterAdapterConfig, deps: InterAdapterDeps) {
    const baseUrl = (config.baseUrl || INTER_DEFAULT_BASE_URL).replace(/\/+$/, "");
    if (!baseUrl.startsWith("https://"))
      throw new PixError("CONFIG_INVALID", "INTER_API_BASE_URL must start with https://");
    this.config = { ...config, baseUrl };
    this.transport = deps.transport;
    this.now = deps.now ?? (() => new Date());
  }

  async createCharge(input: CreatePixChargeInput): Promise<PixCharge> {
    assertChargeInput(input);
    const body: Record<string, unknown> = {
      calendario: { expiracao: input.expiresInSeconds },
      valor: { original: centsToDecimal(input.amountCents) },
      chave: this.config.pixKey,
    };
    if (input.debtor) {
      const doc = input.debtor.document;
      body.devedor = { [doc.length === 11 ? "cpf" : "cnpj"]: doc, nome: input.debtor.name.trim() };
    }
    if (input.payerMessage) body.solicitacaoPagador = input.payerMessage;

    const res = await this.call("PUT", `/pix/v2/cob/${input.txid}`, JSON.stringify(body));
    if (res.status === 200 || res.status === 201) {
      // Never trust that a 2xx created what we asked: a bank that answers a
      // repeated PUT with 200 (or as a revision) must not change the amount.
      const charge = this.chargeFrom(res, input.txid);
      if (charge.amountCents !== input.amountCents)
        throw new PixError("TXID_CONFLICT", "txid already used for another amount", { txid: input.txid });
      return charge;
    }
    if (res.status >= 400 && res.status < 500) {
      // A repeated create (job retry after a lost answer): the bank refuses the
      // second PUT. Same amount and key → it is our charge, return it.
      const existing = await this.findCharge(input.txid);
      if (existing) {
        if (existing.amountCents === input.amountCents) return existing;
        throw new PixError("TXID_CONFLICT", "txid already used for another amount", { txid: input.txid });
      }
    }
    throw this.failure(res);
  }

  async getCharge(txid: string): Promise<PixCharge> {
    assertTxid(txid);
    const charge = await this.findCharge(txid);
    if (!charge) throw new PixError("CHARGE_NOT_FOUND", "no such Pix charge", { txid });
    return charge;
  }

  async cancelCharge(txid: string): Promise<PixCharge> {
    assertTxid(txid);
    const res = await this.call(
      "PATCH",
      `/pix/v2/cob/${txid}`,
      JSON.stringify({ status: "REMOVIDA_PELO_USUARIO_RECEBEDOR" }),
    );
    if (res.status === 200) return this.chargeFrom(res, txid);
    if (res.status === 404) throw new PixError("CHARGE_NOT_FOUND", "no such Pix charge", { txid });
    if (res.status >= 400 && res.status < 500) {
      // Only an active charge can be withdrawn: a paid or expired one is refused.
      // Read it, so the caller sees why (above all: it was paid meanwhile).
      const existing = await this.findCharge(txid);
      if (existing && existing.state !== "active") return existing;
    }
    throw this.failure(res);
  }

  async getReceivedPix(e2eId: string): Promise<ReceivedPix | null> {
    assertE2eId(e2eId);
    const res = await this.call("GET", `/pix/v2/pix/${e2eId}`);
    if (res.status === 404) return null;
    if (res.status !== 200) throw this.failure(res);
    const pix = parseReceivedPix(this.json(res));
    if (!pix || pix.e2eId !== e2eId)
      throw new PixError("PROVIDER_RESPONSE_INVALID", "Banco Inter sent an unexpected Pix", { e2eId });
    return pix;
  }

  async listReceivedPix(from: Date, to: Date, page = 0): Promise<ReceivedPixPage> {
    assertListWindow(from, to, page);
    const query = new URLSearchParams({
      inicio: from.toISOString(),
      fim: to.toISOString(),
      "paginacao.paginaAtual": String(page),
      "paginacao.itensPorPagina": String(LIST_PAGE_SIZE),
    });
    const res = await this.call("GET", `/pix/v2/pix?${query.toString()}`);
    if (res.status !== 200) throw this.failure(res);
    const list = parseReceivedPixList(this.json(res));
    if (!list) throw new PixError("PROVIDER_RESPONSE_INVALID", "Banco Inter sent an unexpected Pix list");
    return list;
  }

  parseWebhook(delivery: PixWebhookDelivery): PixWebhookBatch {
    return checkWebhookDelivery(this.config.webhookSecret, delivery, true);
  }

  private async findCharge(txid: string): Promise<PixCharge | null> {
    const res = await this.call("GET", `/pix/v2/cob/${txid}`);
    if (res.status === 404) return null;
    if (res.status !== 200) throw this.failure(res);
    return this.chargeFrom(res, txid);
  }

  private chargeFrom(res: HttpResponse, txid: string): PixCharge {
    const parsed = cobSchema.safeParse(this.json(res));
    if (!parsed.success)
      throw new PixError("PROVIDER_RESPONSE_INVALID", "Banco Inter sent an unexpected charge", { txid });
    const cob = parsed.data;
    const state = chargeStateOf(cob.status);
    const amountCents = decimalToCents(cob.valor.original);
    const createdAt = new Date(cob.calendario.criacao);
    if (cob.txid !== txid || !state || amountCents === null || Number.isNaN(createdAt.getTime()))
      throw new PixError("PROVIDER_RESPONSE_INVALID", "Banco Inter sent an unexpected charge", { txid });
    if (cob.chave !== this.config.pixKey)
      throw new PixError("PROVIDER_RESPONSE_INVALID", "charge is for another Pix key", { txid });
    return {
      provider: "inter",
      txid,
      state,
      amountCents,
      qrPayload: cob.pixCopiaECola,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + cob.calendario.expiracao * 1000),
      revision: cob.revisao,
    };
  }

  /** One API call with a bearer token; a 401 renews the token and retries once. */
  private async call(method: "GET" | "PUT" | "PATCH", path: string, body?: string): Promise<HttpResponse> {
    const used = await this.accessToken();
    let res = await this.send(method, path, body, used);
    if (res.status === 401) {
      // Drop only the token this call used: another call may already have renewed it.
      if (this.token?.value === used) this.token = null;
      res = await this.send(method, path, body, await this.accessToken());
    }
    return res;
  }

  private send(
    method: "GET" | "PUT" | "PATCH",
    path: string,
    body: string | undefined,
    token: string,
  ): Promise<HttpResponse> {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.config.accountNumber) headers["x-conta-corrente"] = this.config.accountNumber;
    const request: HttpRequest = { method, url: `${this.config.baseUrl}${path}`, headers };
    if (body !== undefined) request.body = body;
    return this.transport(request);
  }

  private accessToken(): Promise<string> {
    const nowMs = this.now().getTime();
    if (this.token && this.token.expiresAt - TOKEN_MARGIN_MS > nowMs)
      return Promise.resolve(this.token.value);
    if (!this.tokenRequest)
      this.tokenRequest = this.fetchToken().finally(() => {
        this.tokenRequest = null;
      });
    return this.tokenRequest;
  }

  private async fetchToken(): Promise<string> {
    const nowMs = this.now().getTime();
    const form = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      grant_type: "client_credentials",
      scope: INTER_SCOPES,
    });
    const res = await this.transport({
      method: "POST",
      url: `${this.config.baseUrl}/oauth/v2/token`,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: form.toString(),
    });
    if (res.status === 400 || res.status === 401 || res.status === 403)
      throw new PixError("PROVIDER_AUTH_FAILED", "Banco Inter refused the client credentials", {
        status: res.status,
      });
    if (res.status !== 200) throw this.failure(res);
    const parsed = tokenSchema.safeParse(this.json(res));
    if (!parsed.success)
      throw new PixError("PROVIDER_RESPONSE_INVALID", "Banco Inter sent an unexpected token answer");
    this.token = { value: parsed.data.access_token, expiresAt: nowMs + parsed.data.expires_in * 1000 };
    return this.token.value;
  }

  private json(res: HttpResponse): unknown {
    try {
      return JSON.parse(res.body);
    } catch {
      throw new PixError("PROVIDER_RESPONSE_INVALID", "Banco Inter answer is not JSON", {
        status: res.status,
      });
    }
  }

  /** Error for a non-success answer: status and the BCB problem title only, never the raw body. */
  private failure(res: HttpResponse): PixError {
    let title: string | undefined;
    try {
      const problem = JSON.parse(res.body) as { title?: unknown };
      if (typeof problem.title === "string") title = problem.title.slice(0, 120);
    } catch {
      // not a problem+json answer
    }
    const details = title ? { status: res.status, title } : { status: res.status };
    if (res.status === 429 || res.status >= 500)
      return new PixError("PROVIDER_UNAVAILABLE", "Banco Inter is unavailable, try again later", details);
    return new PixError("PROVIDER_REJECTED", "Banco Inter refused the request", details);
  }
}
