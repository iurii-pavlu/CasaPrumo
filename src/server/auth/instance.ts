/**
 * The Better Auth instance (B-08, docs/adr/0008-auth.md). Only server code
 * calls it, through the auth service (service.ts): no `/api/auth/*` route is
 * mounted, so sign-up, OAuth and the library's other endpoints do not exist
 * on the network. Better Auth does three things for us: checks the password
 * against the stored hash, creates and looks up sessions (with the sliding
 * 12 h idle deadline), and signs the session cookie. The second step (TOTP,
 * backup codes, B-09) is ours (two-factor.ts), not the library's plugin.
 */
import { eq } from "drizzle-orm";
import { betterAuth } from "better-auth/minimal";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { Database } from "@/db/client";
import { authAccounts, authSessions, authVerifications, users } from "@/db/schema";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  SESSION_IDLE_SECONDS,
  SESSION_REFRESH_SECONDS,
  type RealAuthEnv,
} from "./config";
import { hashPassword, verifyPassword } from "./password";

/**
 * Header that carries the client address to Better Auth. The service builds
 * the headers it passes from scratch, with the address taken the way the
 * journal takes it (last X-Forwarded-For entry), so a client cannot set it.
 */
export const CLIENT_IP_HEADER = "x-cp-client-ip";

/** Cookies are named `cp.session_token` (`__Secure-cp.session_token` on HTTPS). */
export const COOKIE_PREFIX = "cp";

export function createAuth(db: Database, env: RealAuthEnv) {
  return betterAuth({
    appName: "Casa Prumo",
    baseURL: env.baseUrl,
    secret: env.secret,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { users, authSessions, authAccounts, authVerifications },
    }),
    user: {
      modelName: "users",
      additionalFields: {
        role: { type: "string", input: false, required: false },
        status: { type: "string", input: false, required: false },
      },
    },
    session: {
      modelName: "authSessions",
      expiresIn: SESSION_IDLE_SECONDS,
      updateAge: SESSION_REFRESH_SECONDS,
      // Every request reads the session row, so a sign-out or a deactivation takes effect at once (§7).
      cookieCache: { enabled: false },
      // Read with every session (B-09): null means the authenticator code is still owed.
      additionalFields: {
        twoFactorAt: { type: "date", input: false, required: false },
        twoFactorFailures: { type: "number", input: false, required: false },
      },
    },
    account: { modelName: "authAccounts", accountLinking: { enabled: false } },
    verification: { modelName: "authVerifications", storeIdentifier: "hashed" },
    emailAndPassword: {
      enabled: true,
      // Accounts are made by the owner (B-12 invitations) or `npm run auth:set-password`, never by sign-up.
      disableSignUp: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      password: { hash: hashPassword, verify: verifyPassword },
      revokeSessionsOnPasswordReset: true,
    },
    databaseHooks: {
      session: {
        create: {
          // Only active people get a session: invited and deactivated ones are refused (§7).
          async before(session) {
            const [user] = await db
              .select({ status: users.status })
              .from(users)
              .where(eq(users.id, session.userId));
            return user?.status === "active";
          },
        },
      },
    },
    // Errors only, and never their details: a database error carries the query's parameters,
    // such as a session token (BACKEND §8.2: app logs follow the journal's masking).
    logger: {
      level: "error",
      log: (level, message) => console.error(`[auth] ${level}: ${message.split("\n")[0]?.slice(0, 120)}`),
    },
    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      useSecureCookies: env.baseUrl.startsWith("https://"),
      database: { generateId: false },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    // Our own limiter (rate-limit.ts) guards the service; Better Auth's applies only to its HTTP handler.
    rateLimit: { enabled: false },
    telemetry: { enabled: false },
  });
}

export type Auth = ReturnType<typeof createAuth>;
