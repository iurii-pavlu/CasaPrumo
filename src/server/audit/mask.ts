/**
 * Masking for the activity journal (docs/BACKEND.md §8.1): phones and CPF/CNPJ
 * stay partly visible, so the owner can still tell entries apart; passwords,
 * tokens, keys and full card or bank data never reach the journal at all.
 *
 * Two layers, both applied by the journal service to every entry:
 * - by field name, inside `diff`: secrets become "[removed]", phone and
 *   document fields are masked whatever their format;
 * - by pattern, in every text (`summary_ru` and every string inside `diff`):
 *   CNPJ, CPF, card numbers and phone numbers written in a sentence.
 *
 * Masking can only hide more, never less: when in doubt a value is hidden.
 */

/** What replaces a value that must never be logged. */
export const REMOVED = "[removed]";

/** Field names whose value is never logged (passwords, tokens, keys, card and bank data, 2FA). */
const SECRET_KEY =
  /pass(word|wd|phrase)|^pwd$|secret|token|(api|private|secret|access|signing|encryption|master)[_-]?key|authorization|cookie|^session[_-]?(id|token)?$|signature|^card$|card[_-]?(number|no|data)|cvv|cvc|^pan$|iban|account[_-]?(number|no)|agencia|routing|bank[_-]?(account|data)|totp|otp|backup[_-]?codes?|recovery[_-]?codes?|^pin$|certificate|^cert$/i;

/** Field names holding a phone number. */
const PHONE_KEY = /phone|whatsapp|celular|telefone|^tel$|_tel$/i;

/** Field names holding a CPF or CNPJ. */
const DOCUMENT_KEY = /cpf|cnpj|document|tax[_-]?id|^doc$/i;

const MASK = "•";

const digitsOf = (text: string) => text.replace(/\D/g, "");

/**
 * A phone with only its last 4 digits visible, keeping a leading "+" and the
 * country code: "+5547999990000" → "+55•••••••0000". Fewer than 8 digits are
 * hidden entirely.
 */
export function maskPhone(value: string): string {
  const digits = digitsOf(value);
  if (digits.length < 8) return MASK.repeat(Math.max(digits.length, 4));
  const international = value.trim().startsWith("+");
  const head = international ? `+${digits.slice(0, 2)}` : "";
  const hiddenCount = digits.length - 4 - (international ? 2 : 0);
  return `${head}${MASK.repeat(hiddenCount)}${digits.slice(-4)}`;
}

/**
 * CPF (11 digits) with only the middle six visible, the usual Brazilian
 * masking: "123.456.789-09" → "•••.456.789-••". CNPJ (14 digits) keeps the
 * first two and the last two: "12.345.678/0001-90" → "12.•••.•••/••••-90".
 * Anything else is hidden entirely.
 */
export function maskDocument(value: string): string {
  const d = digitsOf(value);
  if (d.length === 11) return `${MASK.repeat(3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${MASK.repeat(2)}`;
  if (d.length === 14)
    return `${d.slice(0, 2)}.${MASK.repeat(3)}.${MASK.repeat(3)}/${MASK.repeat(4)}-${d.slice(12)}`;
  return MASK.repeat(Math.max(d.length, 4));
}

/** Luhn check, so only real-looking card numbers are removed from free text. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

// Order matters (see maskText): documents, then phones, then card numbers.
const CNPJ = /(?<![\d.])\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?![\d])/g;
const CPF = /(?<![\d.])\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)|(?<![\d.,])\d{11}(?![\d.,])/g;
const CARD = /(?<![\d])(?:\d[ -]?){12,18}\d(?![\d])/g;
/**
 * A phone in a sentence: "+55 47 99999-0000", "+5547999990000",
 * "(47) 99999-0000", "47 99999-0000", "99999-0000". Amounts such as
 * "R$ 1.080" or dates such as "07/12" do not match.
 */
const PHONE =
  /\+\d{1,3}[\s.-]?\(?\d{2}\)?[\s.-]?\d{4,5}[\s.-]?\d{4}(?!\d)|(?<![\d/.,])\(?\d{2}\)?[\s.-]?\d{4,5}-\d{4}(?!\d)|(?<![\d/.,])\(\d{2}\)\s?\d{8,9}(?!\d)|(?<![\d/.,-])\d{4,5}-\d{4}(?![\d-])/g;

/**
 * Makes a string safe to store as PostgreSQL text and jsonb: no NUL, no lone
 * UTF-16 surrogates (either would make the insert, and so the whole business
 * transaction, fail).
 */
export function sanitizeText(text: string): string {
  return text.replace(/\u0000/g, "").toWellFormed();
}

/** Masks CNPJ, CPF, card numbers and phones written anywhere in a text. */
export function maskText(text: string): string {
  return sanitizeText(text)
    .replace(CNPJ, (m) => maskDocument(m))
    .replace(CPF, (m) => maskDocument(m))
    .replace(PHONE, (m) => maskPhone(m))
    .replace(CARD, (m) => (luhn(digitsOf(m)) ? REMOVED : m));
}

/**
 * A string under a field name: a phone field with 8 or more digits is masked
 * as a phone, a CPF/CNPJ field as a document (or hidden when it has 8 or more
 * digits but is neither); other text, and short values such as a status, by
 * pattern.
 */
function maskField(value: string, key: string): string {
  const digits = digitsOf(value).length;
  if (key && PHONE_KEY.test(key) && digits >= 8) return maskPhone(value);
  if (key && DOCUMENT_KEY.test(key) && digits >= 8) return maskDocument(value);
  return maskText(value);
}

/**
 * Masks a value for `diff`: walks objects and arrays, removes secret fields,
 * masks phone and document fields by name and every other string by pattern.
 * Returns plain JSON (Dates become ISO strings, undefined and functions go).
 */
export function maskValue(value: unknown, key = ""): unknown {
  if (key && SECRET_KEY.test(key)) return value === null || value === undefined ? value : REMOVED;
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "string") return maskField(value, key);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    // A phone, CPF or CNPJ stored as a number is masked like its text; counts stay.
    if (key && Number.isInteger(value) && Math.abs(value) >= 1e7) {
      const masked = maskField(String(value), key);
      if (masked !== String(value)) return masked;
    }
    return value;
  }
  if (typeof value === "bigint") return maskValue(value.toString(), key);
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((item) => maskValue(item, key));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      // In a diff line `{ phone: { before, after } }` the field name is the parent's.
      const masked = maskValue(v, (k === "before" || k === "after") && key ? key : k);
      if (masked !== undefined) out[sanitizeText(k)] = masked;
    }
    return out;
  }
  return undefined;
}
