/**
 * Google's sign-in for its APIs (C-23, C-24): a form goes to the token
 * endpoint, an access token comes back. It lives for about an hour and a read
 * takes seconds, so it is asked for once a read and never kept.
 */
import { invalidAnswer, isObject, parseJson } from "./answers";
import { AdsError } from "./errors";
import type { AdsTransport } from "./transport";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** OAuth's own codes (RFC 6749 §5.2), and Google's for a service account, that mean the keys are not good, or not any more. */
const BAD_KEYS = [
  "invalid_grant",
  "invalid_client",
  "unauthorized_client",
  "disabled_client",
  "deleted_client",
];

export function googleTokenError(status: number, body: unknown): AdsError {
  const code = isObject(body) ? BAD_KEYS.find((c) => c === body.error) : undefined;
  const what = `Google's sign-in answered ${status}${code ? `, ${code}` : ""}`;
  if (code || status === 401 || status === 403) return new AdsError("ACCESS_DENIED", what);
  if (status === 429) return new AdsError("RATE_LIMITED", what);
  if (status >= 500) return new AdsError("UNAVAILABLE", what);
  return new AdsError("REQUEST_REFUSED", what);
}

/** The secrets of `form` travel in the body, never in an address. */
export async function googleAccessToken(
  platform: string,
  transport: AdsTransport,
  form: Record<string, string>,
  signal?: AbortSignal,
): Promise<string> {
  const { status, body: text } = await transport(
    {
      url: GOOGLE_TOKEN_URL,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(form).toString(),
    },
    signal,
  );
  const body = parseJson(text);
  if (status !== 200) throw googleTokenError(status, body);
  const token = isObject(body) ? body.access_token : null;
  if (typeof token !== "string" || !/^[\x21-\x7e]+$/.test(token))
    throw invalidAnswer(platform)("no access token");
  return token;
}
