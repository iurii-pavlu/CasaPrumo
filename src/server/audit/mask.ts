/**
 * Masking for the activity journal (docs/BACKEND.md §8.1): phones and CPF/CNPJ
 * stay partly visible, so the owner can still tell entries apart; passwords,
 * tokens, keys and full card or bank data never reach the journal at all.
 *
 * Two layers, both applied by the journal service to every entry:
 * - by field name, inside `diff`: secret fields become "[removed]"; phone,
 *   document and Pix key fields are masked whatever their format. Names are
 *   compared by whole words (`apiKey` → api + key, `tokens_in` → tokens + in),
 *   so counters such as `tokens_in` and flags such as `totpEnabled` stay;
 * - by pattern, in every text (`summary_ru`, `entity_id` and every string
 *   inside `diff`): tokens and passwords in links and headers, e-mail
 *   addresses (first letter and domain stay), CNPJ, CPF, phones, wa.me links
 *   and card numbers written in a sentence.
 *
 * Masking may hide more than needed, never less: when in doubt a value is hidden.
 */

/** What replaces a value that must never be logged. */
export const REMOVED = "[removed]";

const MASK = "•";

const digitsOf = (text: string) => text.replace(/\D/g, "");

/** `apiKey` → ["api", "key"]; `X-Amz-Signature` → ["x", "amz", "signature"]; accents dropped. */
export function keyWords(key: string): string[] {
  return key
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** A field with any of these words holds a secret (unless its last word makes it a flag or count). */
const SECRET_WORDS = new Set([
  "password",
  "passwd",
  "passphrase",
  "pwd",
  "senha",
  "secret",
  "secrets",
  "token",
  "jwt",
  "credential",
  "credentials",
  "authorization",
  "cookie",
  "cookies",
  "signature",
  "cvv",
  "cvc",
  "iban",
  "pin",
  "otp",
  "totp",
  "dsn",
  "conta",
  "agencia",
  "agency",
  "routing",
  "verifier",
  "certificate",
  "cert",
]);
/** First word of a `<word> key` pair that names a secret key (`apiKey`, `accessKeyId`). */
const KEY_PREFIXES = new Set([
  "api",
  "private",
  "secret",
  "access",
  "signing",
  "encryption",
  "master",
  "client",
]);
/** Last words that make a field a flag, a count or a reference, not the value itself. */
const NOT_A_VALUE = new Set([
  "id",
  "ids",
  "type",
  "status",
  "enabled",
  "set",
  "count",
  "clicks",
  "total",
  "last4",
  "url",
]);

/** True when a field with this name holds a secret that must never be logged. */
export function isSecretKey(key: string): boolean {
  const w = keyWords(key);
  if (w.length === 0) return false;
  const has = (word: string) => w.includes(word);
  const last = w[w.length - 1];
  if (w.length === 1 && w[0] === "pass") return true;
  if (has("session") && (w.length === 1 || has("token") || (w.length === 2 && last === "id"))) return true;
  if (w.some((word) => SECRET_WORDS.has(word)))
    return !NOT_A_VALUE.has(last) || has("secret") || has("password");
  for (let i = 0; i + 1 < w.length; i++) if (KEY_PREFIXES.has(w[i]) && w[i + 1] === "key") return true;
  if ((has("backup") || has("recovery")) && (has("code") || has("codes"))) return true;
  if (has("connection") && has("string")) return true;
  if (
    has("card") &&
    (w.length === 1 || ["number", "no", "data", "pan", "expiry", "expiration", "validade"].some(has))
  )
    return true;
  if (w.length === 1 && w[0] === "pan") return true;
  if (has("account") && (has("number") || has("no") || has("bank"))) return true;
  if (has("bank") && (has("data") || has("details"))) return true;
  if (has("branch") && has("code")) return true;
  if (has("x") && has("amz")) return true;
  return false;
}

const lastIsReference = (w: string[]) => w.length > 1 && NOT_A_VALUE.has(w[w.length - 1]);

function isPhoneKey(key: string): boolean {
  const w = keyWords(key);
  if (lastIsReference(w)) return false;
  if (w.some((word) => ["phone", "whatsapp", "celular", "telefone", "tel", "mobile"].includes(word)))
    return true;
  return w.includes("wa") && (w.length === 1 || w.includes("link") || w.includes("me"));
}

function isDocumentKey(key: string): boolean {
  const w = keyWords(key);
  if (w.includes("tax") && w.includes("id")) return true;
  if (lastIsReference(w)) return false;
  if (w.includes("cpf") || w.includes("cnpj")) return true;
  return (w.includes("document") || w.includes("doc")) && w.length <= 2;
}

function isPixKey(key: string): boolean {
  const w = keyWords(key);
  return w.includes("pix") && (w.includes("key") || w.includes("chave"));
}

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

/** A Pix key: CPF/CNPJ or phone masked as such, an e-mail as "a•••@host", a random key to its last 4. */
export function maskPixKey(value: string): string {
  const v = value.trim();
  const at = v.indexOf("@");
  if (at > 0) return `${v[0]}${MASK.repeat(3)}${v.slice(at)}`;
  if (v.startsWith("+")) return maskPhone(v);
  const digits = digitsOf(v);
  if (/^[\d.\-/\s]+$/.test(v) && (digits.length === 11 || digits.length === 14)) return maskDocument(v);
  return `${MASK.repeat(4)}${v.slice(-4)}`;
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

/** CPF check digits, so a bare 11-digit order or protocol number is not taken for a CPF. */
function validCpf(d: string): boolean {
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  const check = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return (r === 10 ? 0 : r) === Number(d[len]);
  };
  return check(9) && check(10);
}

/** CNPJ check digits, for the same reason. */
function validCnpj(d: string): boolean {
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const check = (len: number) => {
    const weights =
      len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((acc, weight, i) => acc + weight * Number(d[i]), 0);
    const r = sum % 11;
    return (r < 2 ? 0 : 11 - r) === Number(d[len]);
  };
  return check(12) && check(13);
}

// A number counts only when no letter, digit, "_" or "-" touches it, so ids such as
// a Pix txid "ABC12345678909XYZ", a uuid or an order "OS 2026-0142" are left alone.
const edged = (body: string) => new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${body})(?![\\p{L}\\p{N}_-])`, "gu");

const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const AUTH_HEADER = /\b(Bearer|Basic|Token)\s+[^\s,;"']+/gi;
const URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi;
const SECRET_PARAM =
  /([?&](?:token|access_token|refresh_token|id_token|auth|sig|signature|x-amz-[a-z-]+|key|api_key|apikey|code|secret|password|senha|pwd)=)[^&\s#"']+/gi;
/** An e-mail address: "joana.silva@gmail.com" → "j•••@gmail.com" (LGPD: the person, not the provider). */
const EMAIL = /(?<![\w.%+-])[A-Za-z0-9._%+-]+@(?=[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const WA_LINK = /((?:wa\.me\/|[?&]phone=)\+?)(\d{8,15})/gi;
const CNPJ_FORMATTED = edged("\\d{2}\\.\\d{3}\\.\\d{3}\\/\\d{4}-\\d{2}");
const CPF_FORMATTED = edged("\\d{3}\\.\\d{3}\\.\\d{3}-\\d{2}");
const BARE_DOCUMENT = edged("\\d{11}|\\d{14}");
/**
 * A phone in a sentence: "+55 47 9 9999-0000", "+5547999990000", "5547999990000",
 * "47999990000", "(47) 99999-0000", "(47) 99999 0000", "47 99999-0000",
 * "047 99999-0000", "47.99999.0000", "99999-0000". Amounts ("R$ 1.080"), dates
 * ("07/12", "2026-12-15") and numbers with a year ("2026-0142") do not match.
 */
const PHONE = edged(
  [
    "\\+\\d{1,3}[\\s.-]?\\(?\\d{2}\\)?[\\s.-]?(?:9[\\s.-]?)?\\d{4}[\\s.-]?\\d{4}",
    "55\\d{10,11}",
    "[1-9]{2}9\\d{8}",
    "0?\\(\\d{2}\\)[\\s.-]?(?:9[\\s.-]?)?\\d{4}[\\s.-]?\\d{4}",
    "0?\\d{2}[\\s.](?:9[\\s.-]?)?\\d{4}[\\s.-]?\\d{4}",
    "(?!(?:19|20)\\d\\d-)(?:9[\\s.]?)?\\d{4,5}-\\d{4}",
  ].join("|"),
);
const CARD = edged("\\d(?:[ -]?\\d){12,18}");

/**
 * Makes a string safe to store as PostgreSQL text and jsonb: no NUL, no lone
 * UTF-16 surrogates (PostgreSQL would refuse or replace them, and the row
 * would then no longer match its hash).
 */
export function sanitizeText(text: string): string {
  return text.replace(/\u0000/g, "").toWellFormed();
}

/** Cuts a text to at most `max` UTF-16 units without splitting a character (an emoji) in two. */
export function cutText(text: string, max: number): string {
  const clean = sanitizeText(text);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** Removes tokens and passwords from links and headers, then masks documents, phones and cards. */
export function maskText(text: string): string {
  return sanitizeText(text)
    .replace(JWT, REMOVED)
    .replace(AUTH_HEADER, (_, scheme: string) => `${scheme} ${REMOVED}`)
    .replace(URL_USERINFO, `$1${REMOVED}@`)
    .replace(SECRET_PARAM, `$1${REMOVED}`)
    .replace(EMAIL, (m) => `${m[0]}${MASK.repeat(3)}@`)
    .replace(WA_LINK, (_, head: string, digits: string) => `${head}${maskPhone(digits)}`)
    .replace(CNPJ_FORMATTED, (m) => maskDocument(m))
    .replace(CPF_FORMATTED, (m) => maskDocument(m))
    .replace(BARE_DOCUMENT, (m) => (validCpf(m) || validCnpj(m) ? maskDocument(m) : m))
    .replace(PHONE, (m) => maskPhone(m))
    .replace(CARD, (m) => (luhn(digitsOf(m)) ? REMOVED : m));
}

/**
 * A string under a field name: a Pix key field is masked as a Pix key; a phone
 * field with 8 or more digits keeps its text when the patterns found the phone
 * in it (a wa.me link, a sentence), else is masked as one phone; a CPF/CNPJ
 * field with 8 or more digits as a document; other text by pattern.
 */
function maskField(value: string, key: string): string {
  if (!key) return maskText(value);
  if (isPixKey(key)) return maskPixKey(value);
  const digits = digitsOf(value).length;
  if (isPhoneKey(key) && digits >= 8) {
    const byPattern = maskText(value);
    return digitsOf(byPattern).length <= 6 ? byPattern : maskPhone(value);
  }
  if (isDocumentKey(key) && digits >= 8) return maskDocument(value);
  return maskText(value);
}

/**
 * Masks a value for `diff`: walks objects and arrays, removes secret fields,
 * masks phone, document and Pix key fields by name and every other string by
 * pattern. Booleans stay (a flag such as `totpEnabled` is no secret). Returns
 * plain JSON (Dates become ISO strings, bigints text, undefined and functions go).
 */
export function maskValue(value: unknown, key = ""): unknown {
  if (value === null || value === undefined || typeof value === "boolean") return value;
  if (key && isSecretKey(key)) return REMOVED;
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
