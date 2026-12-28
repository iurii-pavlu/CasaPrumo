/** What the adapters share: reading a provider's JSON without trusting its shape. */
import { AiEngineError, type AiEngineErrorCode } from "./errors";
import type { AiRequest, AiTransport } from "./transport";

export type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
export const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** A whole count, or undefined when it is something else. */
export const countOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000
    ? value
    : undefined;

const byStatus: Record<number, AiEngineErrorCode> = {
  401: "ACCESS_DENIED",
  402: "BILLING",
  403: "ACCESS_DENIED",
  404: "MODEL_UNKNOWN",
  408: "UNAVAILABLE",
  409: "UNAVAILABLE",
  429: "RATE_LIMITED",
};

/** OpenAI and Moonshot answer 429 to an account with no money; waiting does not help there. */
const NO_MONEY = new Set([
  "insufficient_quota",
  "billing_hard_limit_reached",
  "billing_error",
  // Moonshot: no balance, also a 429.
  "exceeded_current_quota_error",
]);

function refusal(who: string, status: number, body: unknown): AiEngineError {
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const noMoney = [error.code, error.type].some((v) => typeof v === "string" && NO_MONEY.has(v));
  const code = noMoney
    ? "BILLING"
    : (byStatus[status] ?? (status >= 500 ? "UNAVAILABLE" : "REQUEST_REFUSED"));
  // Only our words and the number: a provider's message can repeat a part of the key.
  return new AiEngineError(code, `${who} answered ${status}`, 0);
}

/** Sends the question and returns the provider's object; anything but a 200 is an `AiEngineError`. */
export async function askJson(
  who: string,
  transport: AiTransport,
  request: AiRequest,
  signal?: AbortSignal,
): Promise<Json> {
  const { status, body: text } = await transport(request, signal);
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    if (status === 200) throw unreadable(who, "not JSON");
  }
  if (status !== 200) throw refusal(who, status, body);
  if (!isObject(body)) throw unreadable(who, "not an object");
  return body;
}

/** A 200 that cannot be read was billed, and it does not say how much. */
export const unreadable = (who: string, what: string) =>
  new AiEngineError("RESPONSE_INVALID", `${who}'s answer: ${what}`, null);

/** Only a header-safe key: a line break or a space would not go into one. */
export function headerKey(who: string, apiKey: string): string {
  if (!/^[\x21-\x7e]+$/.test(apiKey))
    throw new AiEngineError("ACCESS_DENIED", `${who}'s key holds a space or another odd character`, 0);
  return apiKey;
}

/** Web pages only, in order, each once. */
export function citedPages(
  found: readonly { url: unknown; title: unknown }[],
): { url: string; title: string }[] {
  const pages = new Map<string, { url: string; title: string }>();
  for (const { url, title } of found) {
    let parsed: URL;
    try {
      parsed = new URL(textOf(url));
    } catch {
      continue;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
    if (parsed.username || parsed.password) continue;
    // OpenAI adds utm_source=openai to what it cites; a fragment only marks the quoted words.
    for (const name of [...parsed.searchParams.keys()])
      if (name.startsWith("utm_")) parsed.searchParams.delete(name);
    parsed.hash = "";
    if (parsed.href.length > 500 || pages.has(parsed.href)) continue;
    pages.set(parsed.href, { url: parsed.href, title: textOf(title).slice(0, 300) });
  }
  return [...pages.values()];
}

/** Where the question is asked from: an approximate place, as a phone in that city would give. */
export const REGION = "Santa Catarina";
export const COUNTRY = "BR";
export const TIME_ZONE = "America/Sao_Paulo";
