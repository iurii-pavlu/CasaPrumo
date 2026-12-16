/**
 * Sign-in tables (B-08, docs/BACKEND.md §7, docs/adr/0008-auth.md). Better Auth
 * reads and writes them through its Drizzle adapter, mapped onto our names:
 * `users` is its user model, these are its session, account and verification
 * models. Ids are UUIDv7 from the database, like every other table.
 */
import { bigint, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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
    /**
     * When the second step (authenticator code or backup code, B-09) passed.
     * Null: the password was right but the code is still owed; such a
     * session opens nothing but `/login/2fa`, and only for 10 minutes.
     */
    twoFactorAt: instant("two_factor_at"),
    /** Wrong codes typed on this session's code screen; at 5 the session ends. */
    twoFactorFailures: integer("two_factor_failures").notNull().default(0),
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

/**
 * A person's authenticator secret (B-09, docs/adr/0012-two-factor.md). One
 * row per person. `secret` is AES-256-GCM with SECRETS_MASTER_KEY
 * (`src/server/secrets`, purpose bound to the person). Until `confirmed_at`
 * the row is an enrolment in progress, tied to the session that started it,
 * so a secret shown to one browser is never confirmed from another.
 */
export const authTwoFactor = pgTable("auth_two_factor", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  secret: text("secret").notNull(),
  /** The session that started an unconfirmed enrolment; null once confirmed. */
  enrolSessionId: uuid("enrol_session_id").references(() => authSessions.id, { onDelete: "set null" }),
  confirmedAt: instant("confirmed_at"),
  /** The last time step whose code was accepted: a code works once (RFC 6238 §5.2). */
  lastStep: bigint("last_step", { mode: "number" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * One-time backup codes (B-09): ten per person, made when the authenticator
 * is confirmed. Stored as HMAC-SHA256 with a key from SECRETS_MASTER_KEY; the
 * codes themselves are shown once.
 */
export const authBackupCodes = pgTable(
  "auth_backup_codes",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: instant("used_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("auth_backup_codes_user_code_key").on(t.userId, t.codeHash)],
);

/**
 * Browsers a person has completed a sign-in from (B-09b). The browser keeps a
 * random value in a long-lived httpOnly cookie (`cp.device`, `__Host-` on HTTPS); only its
 * SHA-256 is stored. A sign-in from a browser without a known value, by a
 * person who already has one, is a "new device": journalled and sent to the
 * owner. Rows not seen for 400 days (the cookie's lifetime) are dropped.
 */
export const authDevices = pgTable(
  "auth_devices",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    /** Browser and system as the user agent named them, e.g. "Chrome · Windows". */
    label: text("label").notNull(),
    firstSeenAt: instant("first_seen_at").notNull().defaultNow(),
    lastSeenAt: instant("last_seen_at").notNull().defaultNow(),
  },
  // One browser keeps one value for everyone who signs in on it (a shared office computer).
  (t) => [
    uniqueIndex("auth_devices_user_token_key").on(t.userId, t.tokenHash),
    index("auth_devices_token_hash_idx").on(t.tokenHash),
  ],
);
