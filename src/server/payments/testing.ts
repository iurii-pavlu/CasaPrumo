/**
 * Test support (B-22): a fake Banco Inter that answers like the BCB API Pix,
 * built from the recorded fixtures. The real adapter talks to it through its
 * transport, so contract tests run the real request building end to end
 * without a network. Not used by the app; B-23/B-24 tests may reuse it.
 */
import cobActive from "./fixtures/cob-active.json";
import pixReceived from "./fixtures/pix-received.json";
import problem400 from "./fixtures/problem-400.json";
import token from "./fixtures/token.json";
import type { HttpRequest, HttpResponse, HttpTransport } from "./transport";

export const FIXTURE_PIX_KEY = cobActive.chave;
export const FIXTURE_TXID = cobActive.txid;

interface FakeCob {
  txid: string;
  valor: string;
  chave: string;
  criacao: string;
  expiracao: number;
  solicitacaoPagador?: string;
  paid: boolean;
  /** Withdrawn by the receiver (PATCH, B-27c). */
  removed?: boolean;
}

export interface FakeInterBank {
  transport: HttpTransport;
  /** Every request the adapter sent, in order. */
  requests: HttpRequest[];
  /** A payer pays charge `txid` (or the key, with no txid); returns the webhook body. */
  pay(txid: string | null, valor: string, e2eId: string): string;
  /** Answers the next request with this status and body, once (outage, refusal). */
  failNext(status: number, body?: string): void;
}

const json = (status: number, body: unknown): HttpResponse => ({ status, body: JSON.stringify(body) });

export interface FakeInterBankOptions {
  now: () => Date;
  pixKey?: string;
  /**
   * How the bank answers a second PUT for a known txid: "refuse" (400, as the
   * BCB API does for a charge in use) or "revise" (200 and the new body
   * replaces the old, as a revision would).
   */
  repeatedPut?: "refuse" | "revise";
}

export function createFakeInterBank(options: FakeInterBankOptions): FakeInterBank {
  const pixKey = options.pixKey ?? FIXTURE_PIX_KEY;
  const cobs = new Map<string, FakeCob>();
  const received = new Map<string, Record<string, unknown>>();
  const requests: HttpRequest[] = [];
  const failures: HttpResponse[] = [];

  const cobBody = (cob: FakeCob) => {
    const expired = options.now().getTime() >= new Date(cob.criacao).getTime() + cob.expiracao * 1000;
    return {
      ...cobActive,
      txid: cob.txid,
      chave: cob.chave,
      calendario: { criacao: cob.criacao, expiracao: cob.expiracao },
      valor: { original: cob.valor, modalidadeAlteracao: 0 },
      solicitacaoPagador: cob.solicitacaoPagador,
      status: cob.paid
        ? "CONCLUIDA"
        : cob.removed
          ? "REMOVIDA_PELO_USUARIO_RECEBEDOR"
          : expired
            ? "REMOVIDA_PELO_PSP"
            : "ATIVA",
    };
  };

  const transport: HttpTransport = async (req) => {
    requests.push(req);
    const failure = failures.shift();
    if (failure) return failure;
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/oauth/v2/token") {
      const form = new URLSearchParams(req.body ?? "");
      if (
        form.get("grant_type") !== "client_credentials" ||
        !form.get("client_id") ||
        !form.get("client_secret")
      )
        return json(401, { title: "Unauthorized" });
      return json(200, token);
    }
    if (req.headers.Authorization !== `Bearer ${token.access_token}`)
      return json(401, { title: "Unauthorized" });

    const cobMatch = url.pathname.match(/^\/pix\/v2\/cob\/([^/]+)$/);
    if (cobMatch && req.method === "PUT") {
      const txid = cobMatch[1];
      const known = cobs.has(txid);
      if (known && options.repeatedPut !== "revise")
        return json(400, { ...problem400, detail: "txid em uso" });
      const body = JSON.parse(req.body ?? "{}");
      if (body.chave !== pixKey) return json(400, problem400);
      const cob: FakeCob = {
        txid,
        valor: body.valor.original,
        chave: body.chave,
        criacao: options.now().toISOString(),
        expiracao: body.calendario.expiracao,
        solicitacaoPagador: body.solicitacaoPagador,
        paid: false,
      };
      cobs.set(txid, cob);
      return json(known ? 200 : 201, cobBody(cob));
    }
    if (cobMatch && req.method === "PATCH") {
      const cob = cobs.get(cobMatch[1]);
      if (!cob) return json(404, { title: "Cobrança não encontrada." });
      const body = JSON.parse(req.body ?? "{}");
      if (body.status !== "REMOVIDA_PELO_USUARIO_RECEBEDOR") return json(400, problem400);
      // Only an active charge can be withdrawn.
      if (cobBody(cob).status !== "ATIVA") return json(400, { ...problem400, detail: "cobrança não ativa" });
      cob.removed = true;
      return json(200, cobBody(cob));
    }
    if (cobMatch && req.method === "GET") {
      const cob = cobs.get(cobMatch[1]);
      return cob ? json(200, cobBody(cob)) : json(404, { title: "Cobrança não encontrada." });
    }
    if (url.pathname === "/pix/v2/pix" && req.method === "GET") {
      const from = new Date(url.searchParams.get("inicio") ?? "").getTime();
      const to = new Date(url.searchParams.get("fim") ?? "").getTime();
      const page = Number(url.searchParams.get("paginacao.paginaAtual") ?? "0");
      const size = Number(url.searchParams.get("paginacao.itensPorPagina") ?? "100");
      const all = [...received.values()]
        .filter((p) => {
          const t = new Date(String(p.horario)).getTime();
          return t >= from && t <= to;
        })
        .sort((a, b) => new Date(String(a.horario)).getTime() - new Date(String(b.horario)).getTime());
      return json(200, {
        parametros: {
          inicio: url.searchParams.get("inicio"),
          fim: url.searchParams.get("fim"),
          paginacao: {
            paginaAtual: page,
            itensPorPagina: size,
            quantidadeDePaginas: Math.ceil(all.length / size),
            quantidadeTotalDeItens: all.length,
          },
        },
        pix: all.slice(page * size, (page + 1) * size),
      });
    }
    const pixMatch = url.pathname.match(/^\/pix\/v2\/pix\/([^/]+)$/);
    if (pixMatch && req.method === "GET") {
      const pix = received.get(pixMatch[1]);
      return pix ? json(200, pix) : json(404, { title: "Pix não encontrado." });
    }
    return json(404, { title: "Not found" });
  };

  return {
    transport,
    requests,
    failNext(status, body = "{}") {
      failures.push({ status, body });
    },
    pay(txid, valor, e2eId) {
      // A withdrawn charge cannot be paid: the payer's bank refuses its QR.
      if (txid && cobs.get(txid)?.removed) throw new Error(`charge ${txid} was withdrawn`);
      const entry: Record<string, unknown> = {
        ...pixReceived,
        endToEndId: e2eId,
        valor,
        chave: pixKey,
        horario: options.now().toISOString(),
      };
      if (txid) entry.txid = txid;
      else delete entry.txid;
      received.set(e2eId, entry);
      const cob = txid ? cobs.get(txid) : undefined;
      if (cob && Number(valor.replace(".", "")) >= Number(cob.valor.replace(".", ""))) cob.paid = true;
      return JSON.stringify({ pix: [entry] });
    },
  };
}
