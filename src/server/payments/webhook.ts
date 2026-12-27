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
import { cutText, sanitizeText } from "@/server/audit/mask";
import { PixError } from "./errors";
import { decimalToCents, isValidE2eId, isValidTxid, maskPayerName } from "./format";
import type {
  PixWebhookBatch,
  PixWebhookDelivery,
  ReceivedPix,
  ReceivedPixPage,
  UnreadablePix,
} from "./types";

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
  id: z.string().min(1),
  valor: z.string(),
  status: z.string().min(1),
  // Optional and of any shape: an odd time is dropped, never a reason to refuse the record (S3).
  horario: z.unknown().optional(),
});

/**
 * B-47 S3: only what the panel books is required (EndToEndId, amount, time) and,
 * when present, the refunds, because a refund the panel cannot read must not be
 * booked as "no refund". Everything else (`chave`, `txid`, the payer's text and
 * name) is optional and of any shape; an odd value is dropped, never a reason
 * to refuse the record.
 */
const entrySchema = z.object({
  endToEndId: z.string(),
  valor: z.string(),
  horario: z.string().regex(ISO_TIME),
  txid: z.unknown().optional(),
  chave: z.unknown().optional(),
  infoPagador: z.unknown().optional(),
  pagador: z.unknown().optional(),
  devolucoes: z.array(refundSchema).max(100).nullish(),
});

const bodySchema = z.object({ pix: z.array(z.unknown()).min(1).max(MAX_WEBHOOK_ENTRIES) });

const invalid = (message: string, details: Record<string, unknown> = {}) =>
  new PixError("WEBHOOK_INVALID", message, details);

type PixEntry = z.infer<typeof entrySchema>;

/** Kept from the payer's free text; it is never used for matching. */
const MAX_PAYER_INFO = 140;
/** Longest masked payer name kept ("Joana S."); a longer one is cut, never refused. */
const MAX_PAYER_NAME = 80;
/** Longest refund status kept (BCB statuses are short words). */
const MAX_REFUND_STATUS = 40;

/**
 * A bank text as the database takes it: no NUL character (PostgreSQL refuses
 * U+0000 in text, which would stop the whole booking run), no broken
 * surrogate, cut without splitting a character (B-47 S3 review).
 */
const textOrNull = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const clean = cutText(value, max);
  return clean.trim().length > 0 ? clean : null;
};

const payerNameOf = (pagador: unknown): string | null => {
  const nome = pagador !== null && typeof pagador === "object" ? (pagador as { nome?: unknown }).nome : null;
  return typeof nome === "string" ? sanitizeText(nome) : null;
};

/** A Pix exists since November 2020; a time outside these years is not a Pix record (PostgreSQL refuses year 0). */
const FIRST_PIX_YEAR = 2020;
const LAST_PIX_YEAR = 2999;

/** A real Pix-era time from a BCB text, or null. */
const pixTimeOf = (value: unknown): Date | null => {
  if (typeof value !== "string" || !ISO_TIME.test(value)) return null;
  const at = new Date(value);
  const year = at.getUTCFullYear();
  return Number.isNaN(at.getTime()) || year < FIRST_PIX_YEAR || year > LAST_PIX_YEAR ? null : at;
};

/** What the devoluções gave back: all but those the bank says it did not make (`NAO_REALIZADO`). */
const sumOfMade = (refunds: readonly { amountCents: number; status: string }[]) =>
  refunds.reduce((sum, r) => (r.status === "NAO_REALIZADO" ? sum : sum + r.amountCents), 0);

/** A devolução's time (BCB `horario`: `liquidacao`, else `solicitacao`), or null when there is none to read. */
const refundTimeOf = (horario: unknown): Date | null => {
  if (horario === null || typeof horario !== "object") return null;
  const { liquidacao, solicitacao } = horario as { liquidacao?: unknown; solicitacao?: unknown };
  return pixTimeOf(liquidacao) ?? pixTimeOf(solicitacao);
};

/** One BCB `Pix` object (webhook entry or `GET /pix/{e2eid}` answer) → ReceivedPix; throws WEBHOOK_INVALID. */
function receivedPixOf(entry: PixEntry, index: number): ReceivedPix {
  if (!isValidE2eId(entry.endToEndId)) throw invalid("EndToEndId has the wrong format", { index });
  const amountCents = decimalToCents(entry.valor);
  if (amountCents === null || amountCents <= 0) throw invalid("amount has the wrong format", { index });
  const paidAt = new Date(entry.horario);
  if (
    Number.isNaN(paidAt.getTime()) ||
    paidAt.getUTCFullYear() < FIRST_PIX_YEAR ||
    paidAt.getUTCFullYear() > LAST_PIX_YEAR
  )
    throw invalid("time has the wrong format", { index });
  const refunds = (entry.devolucoes ?? []).map((r, refundIndex) => {
    const cents = decimalToCents(r.valor);
    if (cents === null || cents <= 0)
      throw invalid("refund amount has the wrong format", { index, refundIndex });
    const id = cutText(r.id, 100);
    const status = cutText(r.status, MAX_REFUND_STATUS);
    if (!id || !status) throw invalid("refund id or status has the wrong format", { index, refundIndex });
    const refundedAt = refundTimeOf(r.horario);
    return { id, amountCents: cents, status, ...(refundedAt && { refundedAt }) };
  });
  // A devolução the bank did not make (`NAO_REALIZADO`) gave nothing back: a failed one and the
  // one that then went through, each of the whole Pix, are a record the panel must read.
  const refunded = sumOfMade(refunds);
  if (refunded > amountCents) throw invalid("refunds exceed the amount paid", { index });
  if (new Set(refunds.map((r) => r.id)).size !== refunds.length)
    throw invalid("refund id repeated", { index });
  return {
    e2eId: entry.endToEndId,
    txid: isValidTxid(entry.txid) ? entry.txid : null,
    amountCents,
    paidAt,
    pixKey: textOrNull(entry.chave, 77),
    payerInfo: textOrNull(entry.infoPagador, MAX_PAYER_INFO),
    payerNameMasked: textOrNull(maskPayerName(payerNameOf(entry.pagador)), MAX_PAYER_NAME),
    refunds,
  };
}

/** The record's EndToEndId when readable, else a fingerprint of the record (see UnreadablePix.ref). */
export function unreadableRef(entry: unknown): string {
  const e2e =
    entry !== null && typeof entry === "object" ? (entry as { endToEndId?: unknown }).endToEndId : null;
  if (isValidE2eId(e2e)) return e2e;
  let text: string;
  try {
    text = JSON.stringify(entry) ?? String(entry);
  } catch {
    text = String(entry);
  }
  return `raw:${createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16)}`;
}

/**
 * A single BCB `Pix` object, as `GET /pix/{e2eid}` returns it, checked like a
 * webhook entry. Returns null when it is not one.
 */
export function parseReceivedPix(json: unknown): ReceivedPix | null {
  return readEntry(json, 0);
}

/**
 * Parses a webhook body into received Pix. An entry the panel cannot read is
 * left out and counted (`unreadable`, B-47 S3), so the rest of the delivery is
 * still booked; the whole delivery is refused only when it is not a Pix
 * webhook at all, no entry can be read, or the same EndToEndId came twice with
 * different data (the bank retries; nothing is half-booked). A txid outside
 * the BCB charge format (Pix sent straight to the key, static QR codes)
 * becomes null, so it lands in the unmatched inbox as "no txid". A repeat of
 * the same EndToEndId inside one delivery is dropped.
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
  const unreadable: UnreadablePix[] = [];
  let duplicatesDropped = 0;
  parsed.data.pix.forEach((raw, index) => {
    const pix = readEntry(raw, index);
    if (!pix) {
      unreadable.push({ ref: unreadableRef(raw), index });
      return;
    }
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
    if (sumOfMade(merged) > seen.amountCents) throw invalid("refunds exceed the amount paid", { index });
    const changed =
      merged.length !== seen.refunds.length || merged.some((r, i) => r.status !== seen.refunds[i]?.status);
    byE2e.set(pix.e2eId, { ...seen, refunds: merged });
    if (!changed) duplicatesDropped += 1;
  });
  if (byE2e.size === 0) throw invalid("no Pix entry could be read", { unreadable: unreadable.length });
  return { payments: [...byE2e.values()], duplicatesDropped, unreadable };
}

/** One entry → ReceivedPix, or null when the panel cannot read it. */
function readEntry(raw: unknown, index: number): ReceivedPix | null {
  const parsed = entrySchema.safeParse(raw);
  if (!parsed.success) return null;
  try {
    return receivedPixOf(parsed.data, index);
  } catch (error) {
    if (error instanceof PixError) return null;
    throw error;
  }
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

/**
 * A BCB `GET /pix` answer → one page; null when the answer itself is not one.
 * An entry the panel cannot read is left out and listed in `unreadable`
 * (B-47 S3), so one odd record never stops the reconcile of the others.
 */
export function parseReceivedPixList(json: unknown): ReceivedPixPage | null {
  const parsed = listSchema.safeParse(json);
  if (!parsed.success) return null;
  const payments: ReceivedPix[] = [];
  const unreadable: UnreadablePix[] = [];
  parsed.data.pix.forEach((raw, index) => {
    const pix = readEntry(raw, index);
    if (pix) payments.push(pix);
    else unreadable.push({ ref: unreadableRef(raw), index });
  });
  const { paginaAtual, quantidadeDePaginas } = parsed.data.parametros.paginacao;
  return { payments, page: paginaAtual, pageCount: quantidadeDePaginas, unreadable };
}
