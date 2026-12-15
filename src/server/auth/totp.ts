/**
 * TOTP (RFC 6238) and backup codes for the second sign-in step (B-09,
 * docs/adr/0012-two-factor.md). Plain `node:crypto`, no library: HMAC-SHA1,
 * 6 digits, 30-second steps, which is what Google Authenticator expects.
 * Pure functions only: nothing here touches the database or logs a value.
 */
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Codes one step before and after the current one pass too: a phone clock a little off still works. */
export const TOTP_DRIFT_STEPS = 1;
/** 20 random bytes (160 bits, RFC 4226 §4), 32 base32 characters. */
const SECRET_BYTES = 20;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32 (upper or lower case, spaces and `=` ignored); null for any other character. */
export function base32Decode(text: string): Buffer | null {
  const clean = text.replace(/[\s=]/g, "").toUpperCase();
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) return null;
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new random secret in base32, as the authenticator app stores it. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(SECRET_BYTES));
}

/** The time step of a moment (number of 30-second periods since 1970). */
export function totpStep(atMs: number = Date.now()): number {
  return Math.floor(atMs / 1000 / TOTP_PERIOD_SECONDS);
}

/** The code of one time step (RFC 4226 HOTP with the step as the counter). */
export function totpCode(secret: Uint8Array, step: number, digits: number = TOTP_DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/**
 * The step whose code `code` is, within the allowed drift around `atMs`, or
 * null. Steps at or before `afterStep` are refused: a code works once
 * (RFC 6238 §5.2), so one seen over a shoulder or in a log cannot be replayed.
 * Every candidate is compared in constant time.
 */
export function matchTotp(
  secret: Uint8Array,
  code: string,
  { atMs = Date.now(), afterStep = null }: { atMs?: number; afterStep?: number | null } = {},
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = totpStep(atMs);
  const typed = Buffer.from(code);
  let matched: number | null = null;
  for (let step = now - TOTP_DRIFT_STEPS; step <= now + TOTP_DRIFT_STEPS; step += 1) {
    const same = timingSafeEqual(Buffer.from(totpCode(secret, step)), typed);
    if (same && matched === null && (afterStep === null || step > afterStep)) matched = step;
  }
  return matched;
}

/**
 * The `otpauth://` address the QR code and the "open in the app" link carry
 * (Key URI format of Google Authenticator). The label shows in the app as
 * «Casa Prumo: person@…».
 */
export function otpauthUri(secret: string, account: string, issuer = "Casa Prumo"): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString().replace(/\+/g, "%20")}`;
}

/** The secret in groups of four, easier to type into the app by hand. */
export function groupSecret(secret: string): string {
  return secret.replace(/(.{4})(?=.)/g, "$1 ");
}

// ── Backup codes ────────────────────────────────────────────────────────────

export const BACKUP_CODE_COUNT = 10;
/** No 0/o, 1/l/i: the codes are read off paper. 31 letters, 10 per code: about 49 bits each. */
const BACKUP_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const BACKUP_HALF = 5;

/** Ten new one-time codes, shown once as «abcde-fghjk». */
export function generateBackupCodes(count = BACKUP_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    let raw = "";
    for (let i = 0; i < BACKUP_HALF * 2; i += 1) raw += BACKUP_ALPHABET[randomInt(BACKUP_ALPHABET.length)];
    codes.add(`${raw.slice(0, BACKUP_HALF)}-${raw.slice(BACKUP_HALF)}`);
  }
  return [...codes];
}

/**
 * A typed backup code in its stored form (lower case, no dash or spaces), or
 * null when it cannot be one. Case and the dash do not matter when typing.
 */
export function normalizeBackupCode(typed: string): string | null {
  const clean = typed.toLowerCase().replace(/[\s-]/g, "");
  return clean.length === BACKUP_HALF * 2 && [...clean].every((c) => BACKUP_ALPHABET.includes(c))
    ? clean
    : null;
}

/** What is stored for a backup code: HMAC-SHA256 with a key from the master key, so a database copy alone cannot test guesses. */
export function backupCodeHash(normalized: string, key: Uint8Array): string {
  return createHmac("sha256", key).update(`cp-backup-code-v1:${normalized}`).digest("hex");
}
