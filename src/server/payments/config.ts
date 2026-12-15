/**
 * Which Pix provider runs (B-22). The INTER_* variables decide:
 * - all five connection variables empty → the mock (until the Banco Inter PJ
 *   account exists, owner 15/12/2026);
 * - all five set → the real Banco Inter adapter over mTLS (B-25b);
 * - some set, some empty → start-up stops with CONFIG_INVALID, naming the
 *   empty ones. A half-configured bank never silently falls back to the mock.
 * INTER_WEBHOOK_SECRET is checked in both modes: empty refuses every webhook;
 * set, it must be 32+ letters, digits, "-" or "_" (it is a URL path segment).
 * The optional INTER_API_BASE_URL / INTER_ACCOUNT_NUMBER without the five
 * connection variables is a half configuration too.
 */
import { PixError } from "./errors";
import { InterPixAdapter } from "./inter-adapter";
import { InterMockAdapter, type MockPixStore } from "./mock-adapter";
import { createMtlsTransport, type HttpTransport } from "./transport";
import type { PixProvider } from "./types";
import { MIN_WEBHOOK_SECRET_LENGTH, WEBHOOK_SECRET_PATTERN } from "./webhook";

/** Variables that switch the real adapter on; all or none. */
export const INTER_CONNECTION_VARS = [
  "INTER_CLIENT_ID",
  "INTER_CLIENT_SECRET",
  "INTER_CERT_PATH",
  "INTER_KEY_PATH",
  "INTER_PIX_KEY",
] as const;

export type PixConfig =
  | { mode: "mock"; webhookSecret: string }
  | {
      mode: "inter";
      webhookSecret: string;
      clientId: string;
      clientSecret: string;
      certPath: string;
      keyPath: string;
      pixKey: string;
      baseUrl?: string;
      accountNumber?: string;
    };

type Env = Record<string, string | undefined>;

const value = (env: Env, name: string) => (env[name] ?? "").trim();

/** Reads and checks the Pix settings; never returns or logs a secret's value in an error. */
export function readPixConfig(env: Env = process.env): PixConfig {
  const webhookSecret = value(env, "INTER_WEBHOOK_SECRET");
  if (webhookSecret && !WEBHOOK_SECRET_PATTERN.test(webhookSecret))
    throw new PixError(
      "CONFIG_INVALID",
      `INTER_WEBHOOK_SECRET must be ${MIN_WEBHOOK_SECRET_LENGTH} or more letters, digits, "-" or "_"`,
    );

  const baseUrl = value(env, "INTER_API_BASE_URL");
  const accountNumber = value(env, "INTER_ACCOUNT_NUMBER");
  const missing = INTER_CONNECTION_VARS.filter((name) => !value(env, name));
  if (missing.length === INTER_CONNECTION_VARS.length) {
    if (baseUrl || accountNumber)
      throw new PixError(
        "CONFIG_INVALID",
        "Banco Inter is half configured: optional INTER_* set without the five others",
        {
          missing,
        },
      );
    return { mode: "mock", webhookSecret };
  }
  if (missing.length > 0)
    throw new PixError(
      "CONFIG_INVALID",
      `Banco Inter is half configured: set or empty ${missing.join(", ")}`,
      {
        missing,
      },
    );
  if (!webhookSecret)
    throw new PixError(
      "CONFIG_INVALID",
      "INTER_WEBHOOK_SECRET is required with the real Banco Inter adapter",
    );

  return {
    mode: "inter",
    webhookSecret,
    clientId: value(env, "INTER_CLIENT_ID"),
    clientSecret: value(env, "INTER_CLIENT_SECRET"),
    certPath: value(env, "INTER_CERT_PATH"),
    keyPath: value(env, "INTER_KEY_PATH"),
    pixKey: value(env, "INTER_PIX_KEY"),
    ...(baseUrl ? { baseUrl } : {}),
    ...(accountNumber ? { accountNumber } : {}),
  };
}

export interface CreatePixProviderOptions {
  /** Replaces the mTLS transport of the real adapter (tests). */
  transport?: HttpTransport;
  /** Store of the mock (shared between processes if B-23/B-25a need it). */
  mockStore?: MockPixStore;
  now?: () => Date;
}

/** The provider the app and the worker use, chosen by `readPixConfig`. */
export function createPixProvider(
  env: Env = process.env,
  options: CreatePixProviderOptions = {},
): PixProvider {
  const config = readPixConfig(env);
  if (config.mode === "mock")
    return new InterMockAdapter({
      webhookSecret: config.webhookSecret,
      store: options.mockStore,
      now: options.now,
    });
  const transport = options.transport ?? createMtlsTransport(config.certPath, config.keyPath);
  return new InterPixAdapter(
    {
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      pixKey: config.pixKey,
      webhookSecret: config.webhookSecret,
      baseUrl: config.baseUrl,
      accountNumber: config.accountNumber,
    },
    { transport, now: options.now },
  );
}
