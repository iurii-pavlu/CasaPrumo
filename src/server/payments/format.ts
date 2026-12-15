/**
 * Formats of the BCB API Pix, shared by both adapters (B-22). The database
 * checks the same txid and EndToEndId rules (`src/db/schema/money.ts`).
 */
import { PixError } from "./errors";
import type { CreatePixChargeInput, PixChargeState } from "./types";

/** Invariant 3: `txid` is 26–35 letters and digits. */
export const TXID_PATTERN = /^[a-zA-Z0-9]{26,35}$/;

/** EndToEndId: "E", the payer bank's ISPB (8 digits), yyyyMMddHHmm (12 digits), 11 letters or digits. */
export const E2E_ID_PATTERN = /^E[0-9]{8}[0-9]{12}[a-zA-Z0-9]{11}$/;

/** The BCB amount format: up to 10 integer digits, a dot, exactly 2 decimals ("110.00"). */
const AMOUNT_PATTERN = /^[0-9]{1,10}\.[0-9]{2}$/;

/** Largest charge the panel creates: R$ 1.000.000, the same cap as a quote total (B-15). */
export const MAX_CHARGE_CENTS = 100_000_000;

/** A QR code is payable for at least 1 minute and at most 7 days. */
export const MIN_EXPIRY_SECONDS = 60;
export const MAX_EXPIRY_SECONDS = 7 * 24 * 60 * 60;

/** BCB `solicitacaoPagador` limit. */
export const MAX_PAYER_MESSAGE = 140;

export function isValidTxid(txid: unknown): txid is string {
  return typeof txid === "string" && TXID_PATTERN.test(txid);
}

export function assertTxid(txid: unknown): asserts txid is string {
  if (!isValidTxid(txid)) throw new PixError("TXID_INVALID", "txid must be 26–35 letters and digits");
}

export function isValidE2eId(e2eId: unknown): e2eId is string {
  return typeof e2eId === "string" && E2E_ID_PATTERN.test(e2eId);
}

export function assertE2eId(e2eId: unknown): asserts e2eId is string {
  if (!isValidE2eId(e2eId)) throw new PixError("E2E_ID_INVALID", "EndToEndId has the wrong format");
}

/** 11000 → "110.00". Integer centavos only, never a float in between. */
export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0)
    throw new PixError("INVALID_INPUT", "amount must be whole centavos");
  const text = String(cents).padStart(3, "0");
  return `${text.slice(0, -2)}.${text.slice(-2)}`;
}

/** "110.00" → 11000; null when the text is not in the BCB format. String digits only, no parseFloat. */
export function decimalToCents(text: unknown): number | null {
  if (typeof text !== "string" || !AMOUNT_PATTERN.test(text)) return null;
  const [whole, fraction] = text.split(".");
  const cents = Number(whole) * 100 + Number(fraction);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** BCB `cob` status → `pix_charge_status`; null for a status we do not know. */
export function chargeStateOf(status: unknown): PixChargeState | null {
  switch (status) {
    case "ATIVA":
      return "active";
    case "CONCLUIDA":
      return "paid";
    case "REMOVIDA_PELO_USUARIO_RECEBEDOR":
      return "cancelled";
    case "REMOVIDA_PELO_PSP":
      return "expired";
    default:
      return null;
  }
}

/**
 * Keeps the first name and the initial of the last one: "JOANA DA SILVA" →
 * "Joana S."; a single name stays as it is, capitalised. Stored in
 * `payments.payer_name_masked`; the full name is never kept (LGPD).
 */
export function maskPayerName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const cap = (w: string) => w.charAt(0).toLocaleUpperCase("pt-BR") + w.slice(1).toLocaleLowerCase("pt-BR");
  const first = cap(words[0]);
  if (words.length === 1) return first;
  const last = words[words.length - 1];
  return `${first} ${last.charAt(0).toLocaleUpperCase("pt-BR")}.`;
}

/** Checks a create request before any adapter sends or stores it. */
export function assertChargeInput(input: CreatePixChargeInput): void {
  assertTxid(input.txid);
  const { amountCents, expiresInSeconds, payerMessage, debtor } = input;
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_CHARGE_CENTS)
    throw new PixError("INVALID_INPUT", "amount must be whole centavos between 1 and R$ 1.000.000", {
      amountCents,
    });
  if (
    !Number.isSafeInteger(expiresInSeconds) ||
    expiresInSeconds < MIN_EXPIRY_SECONDS ||
    expiresInSeconds > MAX_EXPIRY_SECONDS
  )
    throw new PixError("INVALID_INPUT", "expiry must be between 1 minute and 7 days", { expiresInSeconds });
  if (
    payerMessage !== undefined &&
    (typeof payerMessage !== "string" || [...payerMessage].length > MAX_PAYER_MESSAGE)
  )
    throw new PixError("INVALID_INPUT", `payer message must be at most ${MAX_PAYER_MESSAGE} characters`);
  if (debtor !== undefined) {
    const nameOk =
      typeof debtor.name === "string" && debtor.name.trim().length > 0 && debtor.name.length <= 200;
    const docOk = typeof debtor.document === "string" && /^([0-9]{11}|[0-9]{14})$/.test(debtor.document);
    if (!nameOk || !docOk)
      throw new PixError("INVALID_INPUT", "debtor needs a name and an 11- or 14-digit document");
  }
}

/** Longest window `listReceivedPix` asks for (the BCB API limits a query to a few days). */
export const MAX_LIST_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function assertListWindow(from: Date, to: Date, page: number): void {
  const a = from instanceof Date ? from.getTime() : NaN;
  const b = to instanceof Date ? to.getTime() : NaN;
  if (Number.isNaN(a) || Number.isNaN(b) || b < a || b - a > MAX_LIST_WINDOW_MS)
    throw new PixError("INVALID_INPUT", "window must be valid dates, from before to, at most 7 days");
  if (!Number.isSafeInteger(page) || page < 0) throw new PixError("INVALID_INPUT", "page must be 0 or more");
}
