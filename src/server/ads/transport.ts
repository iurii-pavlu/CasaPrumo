/**
 * GET over HTTPS for the ad platforms (C-20). An adapter builds the request and
 * hands it over, so tests answer from recorded payloads and nothing in CI talks
 * to a platform.
 */
import { AdsError } from "./errors";

export interface AdsRequest {
  url: string;
  headers: Record<string, string>;
}

export interface AdsResponse {
  status: number;
  body: string;
}

/** Rejects only when no whole answer arrived. */
export type AdsTransport = (request: AdsRequest, signal?: AbortSignal) => Promise<AdsResponse>;

export const ADS_TIMEOUT_MS = 60_000;
/** A page of 500 campaign-days is about 300 KB. */
export const MAX_ADS_RESPONSE_BYTES = 5 * 1024 * 1024;

export const httpsGet: AdsTransport = async ({ url, headers }, signal) => {
  if (!url.startsWith("https://"))
    throw new AdsError("CONFIG_INVALID", "An ad platform is read over https only");
  const deadline = AbortSignal.timeout(ADS_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers,
      // A redirect would carry the token to another address.
      redirect: "error",
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    const decoder = new TextDecoder();
    let size = 0;
    let body = "";
    if (response.body)
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > MAX_ADS_RESPONSE_BYTES)
          throw new AdsError("RESPONSE_INVALID", "The ad platform's answer is too large");
        body += decoder.decode(chunk, { stream: true });
      }
    return { status: response.status, body: body + decoder.decode() };
  } catch (error) {
    if (error instanceof AdsError) throw error;
    // The cause may name the address with its parameters, so it is not kept.
    throw new AdsError("UNAVAILABLE", "The ad platform did not answer");
  }
};
