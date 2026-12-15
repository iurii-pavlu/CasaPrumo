/**
 * Which sign-in the app runs (B-08, docs/adr/0008-auth.md).
 *
 * - **real**: accounts in PostgreSQL, Better Auth sessions, journal entries.
 *   Needs APP_DATABASE_URL (the app's own login, B-03) and BETTER_AUTH_SECRET.
 * - **demo**: the Phase A prototype (any e-mail and password, a role picker),
 *   for builds without a database, such as the phone preview and the
 *   Playwright smoke run. Nothing is checked or stored.
 *
 * Read at request time, never at build time: one build runs on the preview
 * (demo) and on the server (real).
 */

/** Session limits of docs/BACKEND.md §7. */
export const SESSION_IDLE_SECONDS = 12 * 60 * 60;
export const SESSION_MAX_SECONDS = 30 * 24 * 60 * 60;
/** How often an active session's idle deadline moves forward (one write per session at most this often). */
export const SESSION_REFRESH_SECONDS = 5 * 60;

/** docs/BACKEND.md §6: login 5/min/IP. Password-reset requests share the same limit, per IP. */
export const LOGIN_RATE_LIMIT = { max: 5, windowSeconds: 60 } as const;

/** A reset link works once, for one hour. */
export const RESET_TOKEN_SECONDS = 60 * 60;

/** NIST SP 800-63B: at least 8; we ask 10. Better Auth's own upper bound is 128. */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

export interface RealAuthEnv {
  appDatabaseUrl: string;
  secret: string;
  /** Public address of the panel, for links in e-mails (APP_BASE_URL). */
  baseUrl: string;
}

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

/**
 * The real sign-in's settings, or null for the demo. A secret that is set but
 * too short is an error, not the demo: a typo must not switch the check off.
 */
export function realAuthEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): RealAuthEnv | null {
  // CP_AUTH_MODE=demo keeps the clickable demo on a PC whose .env has the database (the demo e2e tests).
  if (env.CP_AUTH_MODE === "demo") return null;
  const appDatabaseUrl = env.APP_DATABASE_URL?.trim() ?? "";
  const secret = env.BETTER_AUTH_SECRET?.trim() ?? "";
  if (!appDatabaseUrl || !secret) return null;
  if (secret.length < 32)
    throw new AuthConfigError(
      "BETTER_AUTH_SECRET must be at least 32 characters (`npm run db:up` makes one).",
    );
  const baseUrl = (env.APP_BASE_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+$/.test(baseUrl))
    throw new AuthConfigError(
      `APP_BASE_URL must be an origin like https://panel.example.com, not "${baseUrl}".`,
    );
  return { appDatabaseUrl, secret, baseUrl };
}

export type AuthMode = "real" | "demo";

export function authMode(env: Readonly<Record<string, string | undefined>> = process.env): AuthMode {
  return realAuthEnv(env) ? "real" : "demo";
}
