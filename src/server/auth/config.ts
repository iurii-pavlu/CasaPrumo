/**
 * Which sign-in the app runs (B-08, docs/adr/0008-auth.md).
 *
 * - **real**: accounts in PostgreSQL, Better Auth sessions, journal entries.
 *   Needs APP_DATABASE_URL (the app's own login, B-03), BETTER_AUTH_SECRET
 *   and SECRETS_MASTER_KEY (authenticator secrets, B-09).
 * - **demo**: the Phase A prototype (any e-mail and password, a role picker),
 *   for builds without a database, such as the phone preview and the
 *   Playwright smoke run. Nothing is checked or stored.
 *
 * Read at request time, never at build time: one build runs on the preview
 * (demo) and on the server (real).
 */
import { readMasterKey } from "../secrets";

/** Session limits of docs/BACKEND.md §7. */
export const SESSION_IDLE_SECONDS = 12 * 60 * 60;
export const SESSION_MAX_SECONDS = 30 * 24 * 60 * 60;
/** How often an active session's idle deadline moves forward (one write per session at most this often). */
export const SESSION_REFRESH_SECONDS = 5 * 60;

/**
 * docs/BACKEND.md §6: login 5/min/IP. Password-reset requests and completed
 * resets share a second window of the same size, per address (IPv6 per /64).
 */
export const LOGIN_RATE_LIMIT = { max: 5, windowSeconds: 60 } as const;

/**
 * Failed sign-in steps per account, whatever the address (B-09): wrong
 * passwords and wrong codes are counted apart, 10 of each in 15 minutes. Then
 * that step waits for the window to end: a delay, never a lock, so someone
 * guessing cannot lock the owner out for good.
 */
export const ACCOUNT_FAILURE_LIMIT = { max: 10, windowSeconds: 15 * 60 } as const;

/** After the password, the code is owed within 10 minutes, or the person starts again. */
export const SECOND_FACTOR_SECONDS = 10 * 60;
/** Wrong codes on one code screen before the half-open session ends (back to the password). */
export const SECOND_FACTOR_ATTEMPTS = 5;

/** A reset link works once, for one hour. */
export const RESET_TOKEN_SECONDS = 60 * 60;

/** An invitation link (B-12) works once, for 7 days; the owner can issue a new one, which voids the old. */
export const INVITE_TOKEN_SECONDS = 7 * 24 * 60 * 60;

/** NIST SP 800-63B: at least 8; we ask 10. Better Auth's own upper bound is 128. */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

export interface RealAuthEnv {
  appDatabaseUrl: string;
  secret: string;
  /** Public address of the panel, for links in e-mails (APP_BASE_URL). */
  baseUrl: string;
  /** SECRETS_MASTER_KEY: encrypts authenticator secrets and keys the backup-code hashes (B-09). */
  masterKey: Buffer;
}

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

type Env = Readonly<Record<string, string | undefined>>;

const LOCAL_HOST = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/**
 * The real sign-in's settings, or null for the demo. Never falls back to the
 * demo by mistake: a short secret, a database login without a secret, or
 * CP_AUTH_MODE=real with something missing is an error, not the demo, and
 * so is the demo where it is refused (`assertDemoAllowed`).
 * CP_AUTH_MODE=demo forces the demo (the demo e2e tests on a PC whose .env
 * has the database); the server's .env sets CP_AUTH_MODE=real (B-38).
 */
export function realAuthEnv(env: Env = process.env): RealAuthEnv | null {
  const forced = env.CP_AUTH_MODE?.trim();
  if (forced && forced !== "real" && forced !== "demo")
    throw new AuthConfigError(`CP_AUTH_MODE must be "real", "demo" or empty, not "${forced}".`);
  const appDatabaseUrl = env.APP_DATABASE_URL?.trim() ?? "";
  const secret = env.BETTER_AUTH_SECRET?.trim() ?? "";
  if (forced === "demo" || (!appDatabaseUrl && !secret && forced !== "real")) {
    assertDemoAllowed(env, forced === "demo");
    return null;
  }
  if (!appDatabaseUrl)
    throw new AuthConfigError("APP_DATABASE_URL is empty: the real sign-in needs the app's database login.");
  if (!secret)
    throw new AuthConfigError(
      "BETTER_AUTH_SECRET is empty while APP_DATABASE_URL is set: run `npm run db:up` to make one, or set CP_AUTH_MODE=demo.",
    );
  if (secret.length < 32)
    throw new AuthConfigError(
      "BETTER_AUTH_SECRET must be at least 32 characters (`npm run db:up` makes one).",
    );
  const production = env.NODE_ENV === "production";
  const given = env.APP_BASE_URL?.trim() ?? "";
  if (production && !given) throw new AuthConfigError("APP_BASE_URL must be set on the server (https://…).");
  const baseUrl = (given || "http://localhost:3000").replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+$/.test(baseUrl))
    throw new AuthConfigError(
      `APP_BASE_URL must be an origin like https://panel.example.com, not "${baseUrl}".`,
    );
  // The session cookie is Secure exactly when the panel is on HTTPS; plain HTTP only on this PC.
  if (production && !baseUrl.startsWith("https://") && !LOCAL_HOST.test(baseUrl))
    throw new AuthConfigError(`APP_BASE_URL must use https:// on the server, not "${baseUrl}".`);
  // Every sign-in needs the authenticator code (B-09), and its secret is stored encrypted.
  let masterKey: Buffer;
  try {
    masterKey = readMasterKey(env);
  } catch (error) {
    throw new AuthConfigError(
      `${error instanceof Error ? error.message : "SECRETS_MASTER_KEY is not usable"} (the real sign-in needs it for 2FA; \`npm run db:up\` makes one).`,
    );
  }
  return { appDatabaseUrl, secret, baseUrl, masterKey };
}

/**
 * The demo has no sign-in and no permission checks (B-10): anyone who opens
 * the address gets the role picker. So it never runs over the company's real
 * data (`CP_DATA_SOURCE=db`), whatever CP_AUTH_MODE says, and a production
 * build (`next start`, the server) runs it only when asked for by name:
 * `CP_AUTH_MODE=demo` (the Playwright smoke run) or the Phase A phone preview
 * on Vercel (`VERCEL=1`, set by Vercel itself; the VPS never has it). A
 * server whose .env lost its sign-in settings stops with an error instead of
 * opening the panel to everybody.
 */
function assertDemoAllowed(env: Env, askedFor: boolean): void {
  if (env.CP_DATA_SOURCE?.trim().toLowerCase() === "db")
    throw new AuthConfigError(
      "CP_DATA_SOURCE=db needs the real sign-in: set APP_DATABASE_URL and BETTER_AUTH_SECRET, not CP_AUTH_MODE=demo.",
    );
  if (env.NODE_ENV === "production" && !askedFor && env.VERCEL !== "1")
    throw new AuthConfigError(
      "The demo (no sign-in) is refused on a production build: set CP_AUTH_MODE=real with APP_DATABASE_URL and BETTER_AUTH_SECRET, or CP_AUTH_MODE=demo on purpose.",
    );
}

export type AuthMode = "real" | "demo";

export function authMode(env: Env = process.env): AuthMode {
  return realAuthEnv(env) ? "real" : "demo";
}
