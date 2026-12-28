/**
 * Write-only secrets at rest (docs/BACKEND.md §16): the Telegram bot token
 * now (B-30), AI keys and 2FA secrets later; and the archives of erased clients (C-30c). AES-256-GCM with the master key
 * from `SECRETS_MASTER_KEY`; the stored value is
 * `v1:<base64url(iv 12 B | tag 16 B | ciphertext)>`. The purpose (e.g.
 * "telegram_bot.token") is bound as associated data, so a value copied into
 * another column does not decrypt there. Nothing here logs or returns a
 * secret in an error message.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const SECRETS_MASTER_KEY_VAR = "SECRETS_MASTER_KEY";
const PREFIX = "v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type SecretErrorCode = "MASTER_KEY_MISSING" | "MASTER_KEY_INVALID" | "SECRET_UNREADABLE";

export class SecretError extends Error {
  readonly code: SecretErrorCode;
  constructor(code: SecretErrorCode, message: string) {
    super(message);
    this.name = "SecretError";
    this.code = code;
  }
}

type Env = Record<string, string | undefined>;

/**
 * The 32-byte master key: 64 hex characters or base64/base64url of 32 bytes
 * (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`).
 */
export function readMasterKey(env: Env = process.env): Buffer {
  const raw = (env[SECRETS_MASTER_KEY_VAR] ?? "").trim();
  if (!raw)
    throw new SecretError(
      "MASTER_KEY_MISSING",
      `${SECRETS_MASTER_KEY_VAR} is empty: secrets cannot be saved or read`,
    );
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, "hex");
  else if (/^[A-Za-z0-9+/_-]{43}=?$/.test(raw)) key = Buffer.from(raw, "base64url");
  if (!key || key.length !== 32)
    throw new SecretError(
      "MASTER_KEY_INVALID",
      `${SECRETS_MASTER_KEY_VAR} must be 32 bytes: 64 hex characters or 43–44 base64 characters`,
    );
  return key;
}

/** `iv 12 B | tag 16 B | ciphertext` of a file, for `purpose` only: 28 bytes longer than the file. */
export function sealBytes(plain: Uint8Array, purpose: string, key: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(purpose, "utf8"));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function openBytes(sealed: Uint8Array, purpose: string, key: Buffer): Buffer {
  const unreadable = () =>
    new SecretError(
      "SECRET_UNREADABLE",
      "Stored secret cannot be decrypted (other master key or damaged value)",
    );
  const raw = Buffer.from(sealed);
  if (raw.length < IV_BYTES + TAG_BYTES) throw unreadable();
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(purpose, "utf8"));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
  } catch {
    throw unreadable();
  }
}

export function encryptSecret(plain: string, purpose: string, key: Buffer): string {
  return PREFIX + sealBytes(Buffer.from(plain, "utf8"), purpose, key).toString("base64url");
}

export function decryptSecret(stored: string, purpose: string, key: Buffer): string {
  // Without the prefix nothing is a stored secret: opened as empty, it is refused the same way.
  const raw = stored.startsWith(PREFIX) ? stored.slice(PREFIX.length) : "";
  return openBytes(Buffer.from(raw, "base64url"), purpose, key).toString("utf8");
}

/** The last four characters, the only part of a secret a screen may show (`••••abcd`). */
export function secretLast4(secret: string): string {
  return secret.slice(-4);
}

export function maskedSecret(last4: string | null | undefined): string | null {
  return last4 ? `••••${last4}` : null;
}
