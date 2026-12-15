/**
 * HTTP transport for the Banco Inter adapter (B-22). The adapter builds every
 * request itself and hands it to a transport, so tests replace the network
 * with recorded answers (contract tests) and nothing in CI talks to a bank.
 *
 * `createMtlsTransport` is the real one: Node's own `https` with the client
 * certificate and key Banco Inter issues (files outside the repository,
 * INTER_CERT_PATH / INTER_KEY_PATH). First used on the server at B-25b.
 */
import { readFileSync } from "node:fs";
import { Agent, request as httpsRequest } from "node:https";
import { PixError } from "./errors";

export interface HttpRequest {
  method: "GET" | "PUT" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  body: string;
}

/** Sends one request; rejects only when no answer arrived (network, timeout). */
export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;

/** A bank answer larger than this is cut off and refused. */
export const MAX_RESPONSE_BYTES = 1024 * 1024;
export const REQUEST_TIMEOUT_MS = 15_000;

/**
 * mTLS transport. Reads the certificate and key once, when created; a missing
 * or unreadable file stops start-up with CONFIG_INVALID (the path is named,
 * the contents never are). Only `https:` URLs are sent.
 */
export function createMtlsTransport(
  certPath: string,
  keyPath: string,
  timeoutMs = REQUEST_TIMEOUT_MS,
): HttpTransport {
  let cert: Buffer;
  let key: Buffer;
  try {
    cert = readFileSync(certPath);
    key = readFileSync(keyPath);
  } catch {
    throw new PixError("CONFIG_INVALID", "Banco Inter certificate or key file cannot be read", {
      certPath,
      keyPath,
    });
  }
  const agent = new Agent({ cert, key, keepAlive: true, minVersion: "TLSv1.2" });

  return (req) =>
    new Promise<HttpResponse>((resolve, reject) => {
      const url = new URL(req.url);
      if (url.protocol !== "https:") {
        reject(new PixError("CONFIG_INVALID", "Banco Inter URL must be https"));
        return;
      }
      const headers: Record<string, string> = { ...req.headers };
      if (req.body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(req.body, "utf8"));
      const call = httpsRequest(url, { method: req.method, headers, agent, timeout: timeoutMs }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            res.destroy();
            reject(new PixError("PROVIDER_RESPONSE_INVALID", "Banco Inter answer too large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
        res.on("error", () => reject(new PixError("PROVIDER_UNAVAILABLE", "Banco Inter connection failed")));
      });
      call.on("timeout", () => call.destroy(new Error("timeout")));
      call.on("error", () => reject(new PixError("PROVIDER_UNAVAILABLE", "Banco Inter did not answer")));
      if (req.body !== undefined) call.write(req.body);
      call.end();
    });
}
