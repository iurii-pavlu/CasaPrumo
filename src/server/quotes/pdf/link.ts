/**
 * The link a client opens to read their quote PDF (B-16, docs/BACKEND.md
 * §4.2, §10): `<APP_BASE_URL>/q/<file id>.<expiry>.<signature>`, valid until
 * the quote's "Válido até" date (7 days by default).
 *
 * The bucket stays private and is never reachable from the internet (ADR
 * 0004: port 8333 on 127.0.0.1 only), so the link points at the panel, which
 * checks the signature and the expiry, then reads the file from storage.
 * The signature is HMAC-SHA-256 with a key derived from BETTER_AUTH_SECRET
 * (HKDF, its own purpose label), so no new secret is needed; changing that
 * secret signs everybody out and voids every client link already sent.
 */
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

const PURPOSE = "casa-prumo/quote-pdf-link/v1";
const TOKEN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;

/** The signing key, derived from the session secret for this one purpose. */
export function quoteLinkKey(secret: string): Buffer {
  if (secret.length < 32) throw new Error("The quote link key needs a secret of at least 32 characters");
  return Buffer.from(hkdfSync("sha256", secret, "", PURPOSE, 32));
}

function signature(key: Buffer, fileId: string, expiresSeconds: number): string {
  return createHmac("sha256", key).update(`qpdf1.${fileId}.${expiresSeconds}`).digest("base64url");
}

/** The token of one PDF file, valid until `expiresAt` (rounded down to the second). */
export function signQuotePdfToken(key: Buffer, fileId: string, expiresAt: Date): string {
  const seconds = Math.floor(expiresAt.getTime() / 1000);
  return `${fileId}.${seconds}.${signature(key, fileId, seconds)}`;
}

/** The full address for the client. `baseUrl` is an origin (APP_BASE_URL). */
export function quotePdfLink(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/q/${token}`;
}

/**
 * The file id of a token that is well-formed, signed with `key` and not
 * expired at `now`; null otherwise (the route answers 404 for every case, so
 * a stranger learns nothing).
 */
export function verifyQuotePdfToken(key: Buffer, token: string, now: Date): string | null {
  const match = TOKEN.exec(token);
  if (!match) return null;
  const [, fileId, secondsText, given] = match;
  const seconds = Number(secondsText);
  const expected = Buffer.from(signature(key, fileId, seconds));
  const actual = Buffer.from(given);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  if (seconds * 1000 <= now.getTime()) return null;
  return fileId;
}
