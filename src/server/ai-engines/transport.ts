/**
 * POST of JSON over HTTPS to an AI provider (C-25). An adapter builds the request and hands it over,
 * so tests answer from recorded payloads and nothing in CI talks to a provider.
 */
import { AiEngineError } from "./errors";

export interface AiRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export interface AiResponse {
  status: number;
  body: string;
}

/** Rejects only when no whole answer arrived. */
export type AiTransport = (request: AiRequest, signal?: AbortSignal) => Promise<AiResponse>;

/** An answer with two web searches takes up to a minute. */
export const AI_TIMEOUT_MS = 180_000;
/** The answer with its search results; a text of 4,000 tokens is about 20 KB. */
export const MAX_AI_RESPONSE_BYTES = 5 * 1024 * 1024;

export const httpsPost: AiTransport = async ({ url, headers, body }, signal) => {
  if (!url.startsWith("https://"))
    throw new AiEngineError("INTERNAL", "An AI provider is asked over https only", 0);
  const deadline = AbortSignal.timeout(AI_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      // A redirect would carry the key to another address.
      redirect: "error",
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    if (response.body)
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > MAX_AI_RESPONSE_BYTES)
          throw new AiEngineError("RESPONSE_INVALID", "The provider's answer is too large", null);
        text += decoder.decode(chunk, { stream: true });
      }
    return { status: response.status, body: text + decoder.decode() };
  } catch (error) {
    if (error instanceof AiEngineError) throw error;
    // The cause may name the address or a header, so it is not kept. The call may still be billed.
    throw new AiEngineError("UNAVAILABLE", "The provider did not answer", null);
  }
};
