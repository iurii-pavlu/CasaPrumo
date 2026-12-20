/**
 * Pix webhook checks shared by both adapters (B-22; BACKEND §4.4, §6).
 *
 * The bank calls `POST <registered URL>/pix` over mTLS: the reverse proxy
 * checks Banco Inter's client certificate (B-25b). Behind it, the request
 * must also carry our shared secret, a random path segment of the registered
 * URL (`INTER_WEBHOOK_SECRET`), because mTLS ends at the proxy. The body is
 * the BCB webhook format `{ "pix": [ ... ] }`. This module only checks and
 * parses: matching, idempotency by `e2e_id` across deliveries (invariant 4)
 * and the ledger are B-24, which also confirms every entry with the bank
 * (`getReceivedPix`) before booking it.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { PixError } from "./errors";
import { decimalToCents, isValidE2eId, isValidTxid, maskPayerName } from "./format";
import type { PixWebhookBatch, PixWebhookDelivery, ReceivedPix, ReceivedPixPage } from "./types";

/** A delivery larger than this is refused before parsing. */
export const MAX_WEBHOOK_BYTES = 256 * 1024;
/** Entries in one delivery; the bank sends a few at a time. */
export const MAX_WEBHOOK_ENTRIES = 500;
/** Shortest shared secret accepted (random, URL-safe). */
export const MIN_WEBHOOK_SECRET_LENGTH = 32;
/** The secret is a URL path segment: letters, digits, "-" and "_" only. */
export const WEBHOOK_SECRET_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

/**
 * True only when both secrets are present, long enough and equal. Compared as
 * SHA-256 digests in constant time, so neither length nor content leaks.
 * An empty configured secret refuses every delivery (fails closed).
 */
export function webhookSecretMatches(
  expected: string | null | undefined,
  provided: string | null | undefined,
): boolean {
  if (!expected || !WEBHOOK_SECRET_PATTERN.test(expected)) return false;
  if (typeof provided !== "string" || provided.length === 0) return false;
  const a = createHash("sha256").update(expected, "utf8").digest();
  const b = createHash("sha256").update(provided, "utf8").digest();
  return timingSafeEqual(a, b);
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

const refundSchema = z.object({
  id: z.string().min(1).max(35),
  rtrId: z.string().max(32).optional(),
  valor: z.string(),
  status: z.string().max(40),
});

const entrySchema = z.object({
  endToEndId: z.string(),
  txid: z.string().nullish(),
  valor: z.string(),
  chave: z.string().min(1).max(77),
  horario: z.string().regex(ISO_TIME),
  infoPagador: z.string().max(140).nullish(),
  pagador: z.object({ nome: z.string().max(200).nullish() }).nullish(),
  devolucoes: z.array(refundSchema).max(100).nullish(),
});

const bodySchema = z.object({ pix: z.array(entrySchema).min(1).max(MAX_WEBHOOK_ENTRIES) });

const invalid = (message: string, details: Record<string, unknown> = {}) =>
  new PixError("WEBHOOK_INVALID", message, details);

type PixEntry = z.infer<typeof entrySchema>;

/** One BCB `Pix` object (webhook entry or `GET /pix/{e2eid}` answer) → ReceivedPix; throws WEBHOOK_INVALID. */
function receivedPixOf(entry: PixEntry, index: number): ReceivedPix {
  if (!isValidE2eId(entry.endToEndId)) throw invalid("EndToEndId has the wrong format", { index });
  const amountCents = decimalToCents(entry.valor);
  if (amountCents === null || amountCents <= 0) throw invalid("amount has the wrong format", { index });
  const paidAt = new Date(entry.horario);
  if (Number.isNaN(paidAt.getTime())) throw invalid("time has the wrong format", { index });
  const refunds = (entry.devolucoes ?? []).map((r, refundIndex) => {
    const cents = decimalToCents(r.valor);
    if (cents === null || cents <= 0)
      throw invalid("refund amount has the wrong format", { index, refundIndex });
    return { id: r.id, amountCents: cents, status: r.status };
  });
  const refunded = refunds.reduce((sum, r) => sum + r.amountCents, 0);
  if (refunded > amountCents) throw invalid("refunds exceed the amount paid", { index });
  if (new Set(refunds.map((r) => r.id)).size !== refunds.length)
    throw invalid("refund id repeated", { index });
  return {
    e2eId: entry.endToEndId,
    txid: isValidTxid(entry.txid) ? entry.txid : null,
    amountCents,
    paidAt,
    pixKey: entry.chave,
    payerInfo: entry.infoPagador ?? null,
    payerNameMasked: maskPayerName(entry.pagador?.nome),
    refunds,
  };
}

/**
 * A single BCB `Pix` object, as `GET /pix/{e2eid}` returns it, checked like a
 * webhook entry. Returns null when it is not one.
 */
export function parseReceivedPix(json: unknown): ReceivedPix | null {
  const parsed = entrySchema.safeParse(json);
  if (!parsed.success) return null;
  try {
    return receivedPixOf(parsed.data, 0);
  } catch {
    return null;
  }
}

/**
 * Parses a webhook body into received Pix. Refuses the whole delivery when
 * any entry is malformed (the bank retries; nothing is half-booked). A txid
 * outside the BCB charge format (Pix sent straight to the key, static QR
 * codes) becomes null, so it lands in the unmatched inbox as "no txid".
 * A repeat of the same EndToEndId inside one delivery is dropped; a repeat
 * with a different amount or txid refuses the delivery.
 */
export function parseWebhookBody(body: string): PixWebhookBatch {
  if (typeof body !== "string" || body.length === 0) throw invalid("empty body");
  if (Buffer.byteLength(body, "utf8") > MAX_WEBHOOK_BYTES) throw invalid("body too large");
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw invalid("body is not JSON");
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success)
    throw invalid("body is not a Pix webhook", {
      issues: parsed.error.issues.slice(0, 5).map((i) => i.path.join(".")),
    });

  const byE2e = new Map<string, ReceivedPix>();
  let duplicatesDropped = 0;
  parsed.data.pix.forEach((entry, index) => {
    const pix = receivedPixOf(entry, index);
    const seen = byE2e.get(pix.e2eId);
    if (!seen) {
      byE2e.set(pix.e2eId, pix);
      return;
    }
    if (seen.amountCents !== pix.amountCents || seen.txid !== pix.txid)
      throw invalid("the same EndToEndId came twice with different data", { index });
    // Same Pix again: keep every refund either copy reports (a later copy may
    // add a refund or move its status on), so none is lost as a "repeat".
    const refunds = new Map(seen.refunds.map((r) => [r.id, r]));
    for (const r of pix.refunds) {
      const known = refunds.get(r.id);
      if (known && known.amountCents !== r.amountCents)
        throw invalid("the same refund came twice with different amounts", { index });
      refunds.set(r.id, r);
    }
    const merged = [...refunds.values()];
    if (merged.reduce((sum, r) => sum + r.amountCents, 0) > seen.amountCents)
      throw invalid("refunds exceed the amount paid", { index });
    const changed =
      merged.length !== seen.refunds.length || merged.some((r, i) => r.status !== seen.refunds[i]?.status);
    byE2e.set(pix.e2eId, { ...seen, refunds: merged });
    if (!changed) duplicatesDropped += 1;
  });
  return { payments: [...byE2e.values()], duplicatesDropped };
}

/**
 * Both adapters' `parseWebhook`: the shared secret first (401, the body is
 * not even parsed), the proxy's client-certificate check on the real
 * adapter, then the body.
 */
export function checkWebhookDelivery(
  expectedSecret: string | null | undefined,
  delivery: PixWebhookDelivery,
  requireClientCert: boolean,
): PixWebhookBatch {
  if (!webhookSecretMatches(expectedSecret, delivery.providedSecret))
    throw new PixError("WEBHOOK_UNAUTHORIZED", "webhook secret missing or wrong", { check: "secret" });
  if (requireClientCert && delivery.clientCertVerified !== true)
    throw new PixError("WEBHOOK_UNAUTHORIZED", "bank client certificate not verified", {
      check: "client_cert",
    });
  return parseWebhookBody(delivery.body);
}

const listSchema = z.object({
  parametros: z.object({
    paginacao: z.object({
      paginaAtual: z.number().int().nonnegative(),
      quantidadeDePaginas: z.number().int().nonnegative(),
    }),
  }),
  pix: z.array(z.unknown()).max(1000),
});

/** A BCB `GET /pix` answer → one page; null when it is not one or any entry is malformed. */
export function parseReceivedPixList(json: unknown): ReceivedPixPage | null {
  const parsed = listSchema.safeParse(json);
  if (!parsed.success) return null;
  const payments: ReceivedPix[] = [];
  for (const entry of parsed.data.pix) {
    const pix = parseReceivedPix(entry);
    if (!pix) return null;
    payments.push(pix);
  }
  const { paginaAtual, quantidadeDePaginas } = parsed.data.parametros.paginacao;
  return { payments, page: paginaAtual, pageCount: quantidadeDePaginas };
}
