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
  method: "GET" | "PUT" | "PATCH" | "POST";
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
  // rejectUnauthorized set explicitly, so NODE_TLS_REJECT_UNAUTHORIZED=0 cannot turn verification off.
  const agent = new Agent({ cert, key, keepAlive: true, minVersion: "TLSv1.2", rejectUnauthorized: true });

  return (req) =>
    new Promise<HttpResponse>((resolve, reject) => {
      let settled = false;
      // Set once the request exists; declared here so an early refusal can clear it.
      // eslint-disable-next-line prefer-const
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const finish = (outcome: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        outcome();
      };
      const fail = (
        code: "PROVIDER_UNAVAILABLE" | "PROVIDER_RESPONSE_INVALID",
        message: string,
        cause?: unknown,
      ) => {
        // The error's code (ECONNRESET, CERT_HAS_EXPIRED…) is safe to keep and tells the certificate alert what failed.
        const errno = (cause as { code?: unknown } | undefined)?.code;
        const details = typeof errno === "string" ? { cause: errno } : {};
        finish(() => reject(new PixError(code, message, details)));
      };

      let url: URL;
      try {
        url = new URL(req.url);
      } catch {
        finish(() => reject(new PixError("CONFIG_INVALID", "Banco Inter URL is not valid")));
        return;
      }
      if (url.protocol !== "https:") {
        finish(() => reject(new PixError("CONFIG_INVALID", "Banco Inter URL must be https")));
        return;
      }
      const headers: Record<string, string> = { ...req.headers };
      if (req.body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(req.body, "utf8"));
      // Redirects are not followed: a 3xx reaches the adapter as a refused answer.
      const call = httpsRequest(url, { method: req.method, headers, agent }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            fail("PROVIDER_RESPONSE_INVALID", "Banco Inter answer too large");
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () =>
          finish(() =>
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
          ),
        );
        res.on("error", (error) => fail("PROVIDER_UNAVAILABLE", "Banco Inter connection failed", error));
        // Aborted mid-body: "end" never comes, so settle here.
        res.on("close", () => fail("PROVIDER_UNAVAILABLE", "Banco Inter connection closed early"));
      });
      // One deadline for the whole call (connect, send, every chunk), not a per-chunk idle timer.
      deadline = setTimeout(() => {
        fail("PROVIDER_UNAVAILABLE", "Banco Inter did not answer in time");
        call.destroy();
      }, timeoutMs);
      call.on("error", (error) => fail("PROVIDER_UNAVAILABLE", "Banco Inter did not answer", error));
      if (req.body !== undefined) call.write(req.body);
      call.end();
    });
}
