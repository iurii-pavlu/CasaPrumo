/**
 * Sign-in tables (B-08, docs/BACKEND.md §7, docs/adr/0008-auth.md). Better Auth
 * reads and writes them through its Drizzle adapter, mapped onto our names:
 * `users` is its user model, these are its session, account and verification
 * models. Ids are UUIDv7 from the database, like every other table.
 */
import { index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { users } from "./people";

/**
 * One row per signed-in device. `expires_at` slides forward while the device
 * is used (12 h idle); `created_at` caps the session at 30 days whatever the use.
 */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: id(),
    /** Random session token; the browser holds it signed in an httpOnly cookie. */
    token: text("token").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: instant("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("auth_sessions_token_key").on(t.token),
    index("auth_sessions_user_id_idx").on(t.userId),
  ],
);

/**
 * How a person signs in. Only `provider_id = 'credential'` (e-mail + password,
 * `password` = argon2id hash) is used; the token columns are Better Auth's
 * shape for providers we do not enable.
 */
export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: id(),
    /** For the credential provider: the user's own id. */
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: instant("access_token_expires_at"),
    refreshTokenExpiresAt: instant("refresh_token_expires_at"),
    scope: text("scope"),
    /** argon2id (PHC string); never logged, never sent to the browser. */
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("auth_accounts_provider_account_key").on(t.providerId, t.accountId),
    index("auth_accounts_user_id_idx").on(t.userId),
  ],
);

/**
 * One-time values: password-reset links (identifier `cp-reset:` + SHA-256 of
 * the token, value = user id). The token itself is only in the e-mail.
 */
export const authVerifications = pgTable(
  "auth_verifications",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: instant("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("auth_verifications_identifier_idx").on(t.identifier)],
);

/**
 * Attempts per key (`login:<ip>`, `reset:<ip>`) in a fixed window
 * (docs/BACKEND.md §6: login 5/min/IP). In the database, so a restart or a
 * second app process does not reset the count.
 */
export const authRateLimits = pgTable(
  "auth_rate_limits",
  {
    key: text("key").primaryKey(),
    windowStart: instant("window_start").notNull().defaultNow(),
    count: integer("count").notNull().default(0),
  },
  (t) => [index("auth_rate_limits_window_start_idx").on(t.windowStart)],
);
