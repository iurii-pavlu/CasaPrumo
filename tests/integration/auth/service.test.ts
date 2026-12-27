import { randomBytes } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Database } from "@/db/client";
import * as schema from "@/db/schema";
import { verifyAuditChain } from "@/server/audit";
import { SESSION_IDLE_SECONDS, SESSION_MAX_SECONDS, type RealAuthEnv } from "@/server/auth/config";
import { createAuth } from "@/server/auth/instance";
import { hashPassword } from "@/server/auth/password";
import {
  getCurrentSession,
  requestPasswordReset,
  resetPassword,
  signIn,
  signOut,
  storePassword,
  type AuthDeps,
  type CookieToSet,
} from "@/server/auth/service";
import { base32Decode, totpCode, totpStep } from "@/server/auth/totp";
import { resetTwoFactor, secondFactorState, submitSecondFactor } from "@/server/auth/two-factor";
import {
  changeOwnPassword,
  confirmIdentity,
  endOtherSessions,
  endOwnSession,
  listOwnSessions,
} from "@/server/auth/account";
import { notifyNewDevice } from "@/server/auth/new-device-alert";
import { clearMockOutbox, mockOutbox } from "@/server/mail";
import { assertAppRole } from "@/server/db";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";

// B-08, docs/BACKEND.md §6, §7, §8.1, on a real PostgreSQL as the app's own login. Sign-in
// commits its own transactions (Better Auth has its own pool), so the tests run in a scratch
// database that is dropped at the end: the journal there cannot be emptied, by design.

const scratch = `casaprumo_auth_${randomBytes(4).toString("hex")}`;
const withDb = (url: string, name: string) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};
const admin = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let ownerDb: Database;
let deps: AuthDeps;

const env: RealAuthEnv = {
  appDatabaseUrl: withDb(appDatabaseUrl(), scratch),
  secret: "test-secret-0123456789abcdef0123456789abcdef",
  baseUrl: "https://panel.casaprumo.example",
  masterKey: Buffer.alloc(32, 7),
};
const PASSWORD = "senha-forte-do-teste";

beforeAll(async () => {
  await admin.query(`create database ${scratch}`);
  ownerDb = createDb(withDb(databaseUrl(), scratch), 2);
  await migrate(ownerDb, { migrationsFolder: "drizzle" });
  const db = createDb(env.appDatabaseUrl, 4);
  await assertAppRole(db);
  deps = { db, auth: createAuth(db, env), env };
}, 60_000);

afterAll(async () => {
  // A connection still closing when the scratch database is dropped gets 57P01: expected here.
  for (const pool of [deps?.db.$client, ownerDb?.$client]) pool?.on("error", () => {});
  await deps?.db.$client.end();
  await ownerDb?.$client.end();
  await admin.query(`drop database if exists ${scratch} with (force)`);
  await admin.end();
});

let seq = 0;
/** A person with a password; status active unless given. */
async function person(status: "active" | "invited" | "inactive" = "active") {
  seq += 1;
  const [user] = await ownerDb
    .insert(schema.users)
    .values({ name: `Pessoa ${seq}`, email: `pessoa${seq}@casaprumo.example`, role: "manager", status })
    .returning();
  await storePassword(ownerDb, user.id, await hashPassword(PASSWORD));
  return user;
}

let ipSeq = 0;
/** Headers as the reverse proxy sends them: the client's claim first, our proxy's entry last. */
function request(cookies: CookieToSet[] = [], ip = `203.0.113.${(ipSeq = (ipSeq % 250) + 1)}`) {
  const headers = new Headers({ "x-forwarded-for": `198.51.100.7, ${ip}`, "user-agent": "Vitest phone" });
  const cookie = cookies
    .filter((c) => c.value)
    .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
    .join("; ");
  if (cookie) headers.set("cookie", cookie);
  return headers;
}

async function lastEntry(action: string) {
  const [entry] = await ownerDb
    .select()
    .from(schema.auditEvents)
    .where(eq(schema.auditEvents.action, action))
    .orderBy(desc(schema.auditEvents.seq))
    .limit(1);
  return entry;
}

/** Authenticator secrets of the test people, as their phones would hold them. */
const phones = new Map<string, string>();

/** The code the person's phone shows now; the replay guard is wound back so tests can sign in often. */
async function phoneCode(userId: string) {
  await ownerDb
    .update(schema.authTwoFactor)
    .set({ lastStep: null })
    .where(eq(schema.authTwoFactor.userId, userId));
  return totpCode(base32Decode(phones.get(userId)!)!, totpStep(Date.now()));
}

/** Password step, then the second step: enrols the phone the first time, the app code after. */
async function completeSecondFactor(userId: string, cookies: CookieToSet[], ip?: string) {
  const state = await secondFactorState(deps, request(cookies));
  if (state.status === "enrol") phones.set(userId, state.secret);
  if (state.status === "none") throw new Error("no half-open session");
  const code =
    state.status === "enrol"
      ? totpCode(base32Decode(state.secret)!, totpStep(Date.now()))
      : await phoneCode(userId);
  const done = await submitSecondFactor(deps, { code }, request(cookies, ip));
  if (done.status !== "ok") throw new Error(`second step failed: ${done.status}`);
  return done;
}

async function signedIn(user: { id: string; email: string }, ip?: string, cookies: CookieToSet[] = []) {
  const result = await signIn(deps, { email: user.email, password: PASSWORD }, request(cookies, ip));
  if (result.status !== "second_factor") throw new Error(`sign-in failed: ${result.status}`);
  const done = await completeSecondFactor(user.id, result.cookies, ip);
  return { ...result, ...done, cookies: result.cookies };
}

beforeEach(() => clearMockOutbox());

describe("sign-in", () => {
  it("signs an active person in after the code, sets a 30-day httpOnly cookie and journals the login", async () => {
    const user = await person();
    const result = await signIn(
      deps,
      { email: `  ${user.email.toUpperCase()} `, password: PASSWORD },
      request([], "203.0.113.200"),
    );
    expect(result.status).toBe("second_factor");
    if (result.status !== "second_factor") return;
    expect(result.userId).toBe(user.id);
    // Password alone journals no login and opens nothing.
    expect((await lastEntry("login"))?.entityId).not.toBe(user.id);
    expect(await getCurrentSession(deps, request(result.cookies))).toBeNull();
    const done = await completeSecondFactor(user.id, result.cookies, "203.0.113.200");
    expect(done.role).toBe("manager");
    const cookie = result.cookies.find((c) => c.name.endsWith("cp.session_token"))!;
    expect(cookie.name).toBe("__Secure-cp.session_token");
    expect(cookie.options).toMatchObject({
      maxAge: SESSION_MAX_SECONDS,
      httpOnly: true,
      secure: true,
      sameSite: "lax",
    });

    const [session] = await ownerDb
      .select()
      .from(schema.authSessions)
      .where(eq(schema.authSessions.userId, user.id));
    // Address as the journal takes it: the last X-Forwarded-For entry, never the client's claim.
    expect(session.ipAddress).toBe("203.0.113.200");
    expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan((SESSION_IDLE_SECONDS - 60) * 1000);
    expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(SESSION_IDLE_SECONDS * 1000);

    const entry = await lastEntry("login");
    expect(entry).toMatchObject({
      section: "auth",
      actorType: "user",
      actorId: user.id,
      actorRole: "manager",
    });
    expect(entry.entityId).toBe(user.id);
    expect(entry.ip).toBe("203.0.113.200");
    const [stored] = await ownerDb.select().from(schema.users).where(eq(schema.users.id, user.id));
    expect(stored.lastLoginAt).not.toBeNull();
  });

  it("refuses a wrong password and an unknown address the same way, without journalling the typed address", async () => {
    const user = await person();
    expect(await signIn(deps, { email: user.email, password: "wrong-password-1" }, request())).toEqual({
      status: "invalid",
    });
    const wrong = await lastEntry("login_failed");
    expect(wrong).toMatchObject({
      result: "error",
      errorCode: "INVALID_CREDENTIALS",
      entityId: user.id,
      actorId: null,
    });

    const typed = "nobody-here@casaprumo.example";
    expect(await signIn(deps, { email: typed, password: PASSWORD }, request())).toEqual({
      status: "invalid",
    });
    const unknown = await lastEntry("login_failed");
    expect(unknown.entityId).toBeNull();
    expect(JSON.stringify(unknown)).not.toContain("nobody-here");
    expect(await ownerDb.$count(schema.authSessions, eq(schema.authSessions.userId, user.id))).toBe(0);
  });

  it("refuses invited and deactivated people even with the right password", async () => {
    for (const status of ["invited", "inactive"] as const) {
      const user = await person(status);
      expect(await signIn(deps, { email: user.email, password: PASSWORD }, request())).toEqual({
        status: "invalid",
      });
      expect((await lastEntry("login_failed")).errorCode).toBe("ACCOUNT_NOT_ACTIVE");
      expect(await ownerDb.$count(schema.authSessions, eq(schema.authSessions.userId, user.id))).toBe(0);
    }
  });

  it("allows 5 attempts a minute per address and journals only the first refused one", async () => {
    const user = await person();
    const ip = "192.0.2.55";
    const before = await ownerDb.$count(schema.auditEvents, eq(schema.auditEvents.errorCode, "RATE_LIMITED"));
    for (let i = 0; i < 5; i++)
      expect(
        (await signIn(deps, { email: user.email, password: "wrong-password-1" }, request([], ip))).status,
      ).toBe("invalid");
    for (let i = 0; i < 3; i++)
      expect(await signIn(deps, { email: user.email, password: PASSWORD }, request([], ip))).toEqual({
        status: "rate_limited",
      });
    expect(await ownerDb.$count(schema.auditEvents, eq(schema.auditEvents.errorCode, "RATE_LIMITED"))).toBe(
      before + 1,
    );
    // Another address is not affected; the window resets after a minute.
    expect(
      (await signIn(deps, { email: user.email, password: PASSWORD }, request([], "192.0.2.56"))).status,
    ).toBe("second_factor");
    await ownerDb.execute(
      sql`update auth_rate_limits set window_start = now() - interval '61 seconds' where key = ${`login:${ip}`}`,
    );
    expect((await signIn(deps, { email: user.email, password: PASSWORD }, request([], ip))).status).toBe(
      "second_factor",
    );
  });
});

describe("sessions", () => {
  it("knows the signed-in person and moves the 12 h idle deadline while they are active", async () => {
    const user = await person();
    const { cookies } = await signedIn(user);
    const current = await getCurrentSession(deps, request(cookies));
    expect(current).toMatchObject({ userId: user.id, name: user.name, role: "manager", email: user.email });

    // Last used 10 minutes ago: the next request moves the deadline 12 h from now.
    await ownerDb.execute(
      sql`update auth_sessions set expires_at = now() + make_interval(secs => ${SESSION_IDLE_SECONDS - 600}) where user_id = ${user.id}`,
    );
    await getCurrentSession(deps, request(cookies));
    const [session] = await ownerDb
      .select()
      .from(schema.authSessions)
      .where(eq(schema.authSessions.userId, user.id));
    expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan((SESSION_IDLE_SECONDS - 60) * 1000);
  });

  it("ends a session after 12 h without use", async () => {
    const user = await person();
    const { cookies } = await signedIn(user);
    await ownerDb.execute(
      sql`update auth_sessions set expires_at = now() - interval '1 second' where user_id = ${user.id}`,
    );
    expect(await getCurrentSession(deps, request(cookies))).toBeNull();
  });

  it("ends a session 30 days after sign-in, however active", async () => {
    const user = await person();
    const { cookies } = await signedIn(user);
    await ownerDb.execute(
      sql`update auth_sessions set created_at = now() - interval '30 days 1 minute' where user_id = ${user.id}`,
    );
    expect(await getCurrentSession(deps, request(cookies))).toBeNull();
    expect(await ownerDb.$count(schema.authSessions, eq(schema.authSessions.userId, user.id))).toBe(0);
  });

  it("drops the session of a person deactivated after signing in", async () => {
    const user = await person();
    const { cookies } = await signedIn(user);
    await ownerDb.update(schema.users).set({ status: "inactive" }).where(eq(schema.users.id, user.id));
    expect(await getCurrentSession(deps, request(cookies))).toBeNull();
  });

  it("refuses a forged cookie", async () => {
    const user = await person();
    const { cookies } = await signedIn(user);
    const forged = cookies.map((c) => ({ ...c, value: c.value.replace(/^[^.]+/, "x".repeat(32)) }));
    expect(await getCurrentSession(deps, request(forged))).toBeNull();
  });

  it("signs out: deletes this device's session, clears the cookie and journals it", async () => {
    const user = await person();
    const first = await signedIn(user);
    const second = await signedIn(user);
    const { cookies } = await signOut(deps, request(first.cookies));
    expect(cookies[0]).toMatchObject({ value: "", options: { maxAge: 0 } });
    expect(await getCurrentSession(deps, request(first.cookies))).toBeNull();
    expect(await getCurrentSession(deps, request(second.cookies))).not.toBeNull();
    expect(await lastEntry("logout")).toMatchObject({ actorId: user.id, entityId: user.id, result: "ok" });
    // Signing out again (or without a session) only clears the cookie.
    expect((await signOut(deps, request(first.cookies))).cookies).toHaveLength(1);
  });

  it("ends the browser's earlier session when it signs in again", async () => {
    const user = await person();
    const first = await signedIn(user);
    const again = await signedIn(user, undefined, first.cookies);
    expect(await getCurrentSession(deps, request(first.cookies))).toBeNull();
    expect(await getCurrentSession(deps, request(again.cookies))).not.toBeNull();
  });

  it("treats a failed session lookup as signed out", async () => {
    const user = await person();
    const { cookies } = await signedIn(user);
    const broken: AuthDeps = {
      ...deps,
      auth: {
        ...deps.auth,
        api: {
          ...deps.auth.api,
          getSession: async () => {
            throw new Error("database gone");
          },
        },
      } as unknown as AuthDeps["auth"],
    };
    expect(await getCurrentSession(broken, request(cookies))).toBeNull();
  });
});

describe("password reset", () => {
  const tokenFrom = (text: string) => /#token=([A-Za-z0-9_-]{43})/.exec(text)?.[1] ?? "";

  it("mails a one-hour link to an active account and stores only a hash of the token", async () => {
    const user = await person();
    expect(await requestPasswordReset(deps, { email: user.email.toUpperCase() }, request())).toEqual({
      status: "sent",
    });
    const [mail] = mockOutbox();
    expect(mail.to).toBe(user.email);
    expect(mail.text).toContain("https://panel.casaprumo.example/reset/new#token=");
    const token = tokenFrom(mail.text);
    const rows = await ownerDb
      .select()
      .from(schema.authVerifications)
      .where(eq(schema.authVerifications.value, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].identifier).toMatch(/^cp-reset:[0-9a-f]{64}$/);
    expect(rows[0].identifier).not.toContain(token);
    expect(await lastEntry("password_reset_requested")).toMatchObject({ entityId: user.id, actorId: null });
  });

  it("answers the same for unknown and inactive addresses and mails nothing", async () => {
    const inactive = await person("inactive");
    for (const email of ["ninguem@casaprumo.example", inactive.email, "not an address"])
      expect(await requestPasswordReset(deps, { email }, request())).toEqual({ status: "sent" });
    expect(mockOutbox()).toHaveLength(0);
  });

  it("sets the new password once, signs out every device and journals it", async () => {
    const user = await person();
    const device = await signedIn(user);
    await requestPasswordReset(deps, { email: user.email }, request());
    await requestPasswordReset(deps, { email: user.email }, request());
    const [older, newer] = mockOutbox().map((m) => tokenFrom(m.text));

    expect(await resetPassword(deps, { token: newer, password: "curta" }, request())).toEqual({
      status: "weak_password",
    });
    // A newer link replaces the older one.
    expect(await resetPassword(deps, { token: older, password: "nova-senha-longa" }, request())).toEqual({
      status: "invalid_token",
    });
    expect(await resetPassword(deps, { token: newer, password: "nova-senha-longa" }, request())).toEqual({
      status: "ok",
    });
    expect(await resetPassword(deps, { token: newer, password: "outra-senha-longa" }, request())).toEqual({
      status: "invalid_token",
    });

    expect(await getCurrentSession(deps, request(device.cookies))).toBeNull();
    expect((await signIn(deps, { email: user.email, password: PASSWORD }, request())).status).toBe("invalid");
    expect((await signIn(deps, { email: user.email, password: "nova-senha-longa" }, request())).status).toBe(
      "second_factor",
    );
    const entry = await lastEntry("password_reset");
    expect(entry).toMatchObject({ entityId: user.id, result: "ok" });
    expect(JSON.stringify(entry)).not.toContain("nova-senha-longa");
    const [account] = await ownerDb
      .select()
      .from(schema.authAccounts)
      .where(and(eq(schema.authAccounts.userId, user.id), eq(schema.authAccounts.providerId, "credential")));
    expect(account.password).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  });

  it("ends every other link of the person when one is used (two requests at once)", async () => {
    const user = await person();
    await requestPasswordReset(deps, { email: user.email }, request());
    const first = tokenFrom(mockOutbox()[0].text);
    // A second link that slipped in beside the first, as two simultaneous requests can leave.
    await ownerDb.insert(schema.authVerifications).values({
      identifier: "cp-reset:" + "0".repeat(64),
      value: user.id,
      expiresAt: new Date(Date.now() + 3600_000),
    });
    expect(
      (await resetPassword(deps, { token: first, password: "nova-senha-longa" }, request())).status,
    ).toBe("ok");
    const left = await ownerDb
      .select()
      .from(schema.authVerifications)
      .where(eq(schema.authVerifications.value, user.id));
    expect(left).toHaveLength(0);
  });

  it("refuses an expired link", async () => {
    const user = await person();
    await requestPasswordReset(deps, { email: user.email }, request());
    const token = tokenFrom(mockOutbox()[0].text);
    await ownerDb.execute(
      sql`update auth_verifications set expires_at = now() - interval '1 second' where value = ${user.id}`,
    );
    expect(await resetPassword(deps, { token, password: "nova-senha-longa" }, request())).toEqual({
      status: "invalid_token",
    });
  });
});

describe("second step (B-09)", () => {
  async function passwordStep(user: { email: string }, cookies: CookieToSet[] = []) {
    const result = await signIn(deps, { email: user.email, password: PASSWORD }, request(cookies));
    if (result.status !== "second_factor") throw new Error(`sign-in failed: ${result.status}`);
    return result.cookies;
  }
  const nowCode = (secret: string, shift = 0) =>
    totpCode(base32Decode(secret)!, totpStep(Date.now()) + shift);

  it("enrols the phone at the first sign-in: secret encrypted, ten hashed backup codes, journalled", async () => {
    const user = await person();
    const cookies = await passwordStep(user);
    const state = await secondFactorState(deps, request(cookies));
    expect(state.status).toBe("enrol");
    if (state.status !== "enrol") return;
    expect(state.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(state.uri).toContain(`secret=${state.secret}`);
    // The same half-open session sees the same secret on reload.
    expect(await secondFactorState(deps, request(cookies))).toEqual(state);

    const [stored] = await ownerDb
      .select()
      .from(schema.authTwoFactor)
      .where(eq(schema.authTwoFactor.userId, user.id));
    expect(stored.secret).not.toContain(state.secret);
    expect(stored.confirmedAt).toBeNull();

    // A backup code means nothing before enrolment; a wrong code costs one of five tries.
    expect(await submitSecondFactor(deps, { code: "abcde-fghjk" }, request(cookies))).toEqual({
      status: "invalid",
      attemptsLeft: 4,
    });
    const done = await submitSecondFactor(deps, { code: nowCode(state.secret) }, request(cookies));
    expect(done.status).toBe("ok");
    if (done.status !== "ok") return;
    expect(done.backupCodes).toHaveLength(10);
    expect(new Set(done.backupCodes).size).toBe(10);
    phones.set(user.id, state.secret);

    const codes = await ownerDb
      .select()
      .from(schema.authBackupCodes)
      .where(eq(schema.authBackupCodes.userId, user.id));
    expect(codes).toHaveLength(10);
    for (const code of done.backupCodes!) expect(JSON.stringify(codes)).not.toContain(code.replace("-", ""));
    const [account] = await ownerDb.select().from(schema.users).where(eq(schema.users.id, user.id));
    expect(account.totpEnabled).toBe(true);
    expect(await lastEntry("two_factor_enabled")).toMatchObject({ entityId: user.id, actorId: user.id });
    expect(await lastEntry("login")).toMatchObject({ entityId: user.id });
    const entries = await ownerDb.select().from(schema.auditEvents);
    expect(JSON.stringify(entries)).not.toContain(state.secret);
    expect(await getCurrentSession(deps, request(cookies))).toMatchObject({ userId: user.id });
    // Once confirmed, the next sign-in asks for the code and shows no secret.
    const next = await passwordStep(user);
    expect(await secondFactorState(deps, request(next))).toMatchObject({ status: "verify" });
  });

  it("binds an unconfirmed secret to the session that was shown it", async () => {
    const user = await person();
    const first = await passwordStep(user);
    const shown = await secondFactorState(deps, request(first));
    const second = await passwordStep(user);
    const other = await secondFactorState(deps, request(second));
    if (shown.status !== "enrol" || other.status !== "enrol") throw new Error("expected enrolment");
    expect(other.secret).not.toBe(shown.secret);
    // The first browser's secret is no longer the one being set up.
    expect((await submitSecondFactor(deps, { code: nowCode(shown.secret) }, request(first))).status).toBe(
      "invalid",
    );
    expect((await submitSecondFactor(deps, { code: nowCode(other.secret) }, request(second))).status).toBe(
      "ok",
    );
  });

  it("refuses a code that was already used", async () => {
    const user = await person();
    await signedIn(user);
    const code = await phoneCode(user.id);
    const first = await passwordStep(user);
    expect((await submitSecondFactor(deps, { code }, request(first))).status).toBe("ok");
    const second = await passwordStep(user);
    expect(await submitSecondFactor(deps, { code }, request(second))).toEqual({
      status: "invalid",
      attemptsLeft: 4,
    });
    expect((await lastEntry("login_failed")).errorCode).toBe("TWO_FACTOR_INVALID");
  });

  it("accepts each backup code once and journals how many are left", async () => {
    const user = await person();
    const { backupCodes } = await signedIn(user);
    const [code] = backupCodes!;
    const first = await passwordStep(user);
    expect((await submitSecondFactor(deps, { code: ` ${code.toUpperCase()} ` }, request(first))).status).toBe(
      "ok",
    );
    expect((await lastEntry("login")).summaryRu).toContain("осталось кодов: 9");
    const second = await passwordStep(user);
    expect((await submitSecondFactor(deps, { code }, request(second))).status).toBe("invalid");
  });

  it("ends the half-open session after five wrong codes", async () => {
    const user = await person();
    await signedIn(user);
    const cookies = await passwordStep(user);
    for (let left = 4; left >= 1; left--)
      expect(await submitSecondFactor(deps, { code: "000000" }, request(cookies))).toEqual({
        status: "invalid",
        attemptsLeft: left,
      });
    expect(await submitSecondFactor(deps, { code: "000000" }, request(cookies))).toEqual({
      status: "too_many",
    });
    expect((await lastEntry("login_failed")).errorCode).toBe("TWO_FACTOR_TOO_MANY");
    // The right code no longer helps: the password is needed again.
    expect(await submitSecondFactor(deps, { code: await phoneCode(user.id) }, request(cookies))).toEqual({
      status: "expired",
    });
  });

  it("slows an account down after 10 wrong codes in 15 minutes, from any device", async () => {
    const user = await person();
    await signedIn(user);
    for (let round = 0; round < 2; round++) {
      const cookies = await passwordStep(user);
      for (let i = 0; i < 5; i++) await submitSecondFactor(deps, { code: "000000" }, request(cookies));
    }
    const cookies = await passwordStep(user);
    const before = await ownerDb.$count(
      schema.auditEvents,
      eq(schema.auditEvents.errorCode, "ACCOUNT_RATE_LIMITED"),
    );
    for (let i = 0; i < 2; i++)
      expect(await submitSecondFactor(deps, { code: await phoneCode(user.id) }, request(cookies))).toEqual({
        status: "rate_limited",
      });
    expect(
      await ownerDb.$count(schema.auditEvents, eq(schema.auditEvents.errorCode, "ACCOUNT_RATE_LIMITED")),
    ).toBe(before + 1);
    await ownerDb.execute(
      sql`update auth_rate_limits set window_start = now() - interval '16 minutes' where key = ${`2fa-user:${user.id}`}`,
    );
    expect(
      (await submitSecondFactor(deps, { code: await phoneCode(user.id) }, request(cookies))).status,
    ).toBe("ok");
  });

  it("slows an account down after 10 wrong passwords in 15 minutes, from any address", async () => {
    const user = await person();
    for (let i = 0; i < 10; i++)
      expect(
        (await signIn(deps, { email: user.email, password: "wrong-password-1" }, request())).status,
      ).toBe("invalid");
    expect(await signIn(deps, { email: user.email, password: PASSWORD }, request())).toEqual({
      status: "rate_limited",
    });
    expect((await lastEntry("login_failed")).errorCode).toBe("ACCOUNT_RATE_LIMITED");
    // An address without an account gets the same answer after as many tries.
    const unknown = `ninguem-${seq}@casaprumo.example`;
    for (let i = 0; i < 10; i++) await signIn(deps, { email: unknown, password: PASSWORD }, request());
    expect(await signIn(deps, { email: unknown, password: PASSWORD }, request())).toEqual({
      status: "rate_limited",
    });
  });

  it("gives a half-open session ten minutes", async () => {
    const user = await person();
    const cookies = await passwordStep(user);
    await ownerDb.execute(
      sql`update auth_sessions set created_at = now() - interval '11 minutes' where user_id = ${user.id}`,
    );
    expect(await secondFactorState(deps, request(cookies))).toEqual({ status: "none" });
    expect(await ownerDb.$count(schema.authSessions, eq(schema.authSessions.userId, user.id))).toBe(0);
  });

  it("signs out a half-open session without journalling a logout", async () => {
    const user = await person();
    const cookies = await passwordStep(user);
    const before = await ownerDb.$count(schema.auditEvents, eq(schema.auditEvents.action, "logout"));
    await signOut(deps, request(cookies));
    expect(await ownerDb.$count(schema.authSessions, eq(schema.authSessions.userId, user.id))).toBe(0);
    expect(await ownerDb.$count(schema.auditEvents, eq(schema.auditEvents.action, "logout"))).toBe(before);
  });

  it("refuses a sign-in whose password changed while it was being checked", async () => {
    const user = await person();
    const racing: AuthDeps = {
      ...deps,
      auth: {
        ...deps.auth,
        api: {
          ...deps.auth.api,
          signInEmail: (async (...args: Parameters<typeof deps.auth.api.signInEmail>) => {
            const result = await deps.auth.api.signInEmail(...args);
            await ownerDb.execute(
              sql`update auth_accounts set updated_at = now() + interval '1 second' where user_id = ${user.id}`,
            );
            return result;
          }) as typeof deps.auth.api.signInEmail,
        },
      } as unknown as AuthDeps["auth"],
    };
    expect(await signIn(racing, { email: user.email, password: PASSWORD }, request())).toEqual({
      status: "invalid",
    });
    expect((await lastEntry("login_failed")).errorCode).toBe("PASSWORD_CHANGED");
    expect(await ownerDb.$count(schema.authSessions, eq(schema.authSessions.userId, user.id))).toBe(0);
  });

  it("waits for a password change still in progress before letting a sign-in stand", async () => {
    const user = await person();
    let release!: () => void;
    let changing!: Promise<unknown>;
    const racing: AuthDeps = {
      ...deps,
      auth: {
        ...deps.auth,
        api: {
          ...deps.auth.api,
          signInEmail: (async (...args: Parameters<typeof deps.auth.api.signInEmail>) => {
            const result = await deps.auth.api.signInEmail(...args);
            // Another request changes the password and holds the row until it commits.
            let locked!: () => void;
            const isLocked = new Promise<void>((r) => (locked = r));
            changing = ownerDb.transaction(async (tx) => {
              await tx.execute(
                sql`select 1 from auth_accounts where user_id = ${user.id} and provider_id = 'credential' for update`,
              );
              await tx.execute(
                sql`update auth_accounts set updated_at = now() + interval '1 second' where user_id = ${user.id}`,
              );
              locked();
              await new Promise<void>((r) => (release = r));
            });
            await isLocked;
            setTimeout(() => release(), 300);
            return result;
          }) as typeof deps.auth.api.signInEmail,
        },
      } as unknown as AuthDeps["auth"],
    };
    expect(await signIn(racing, { email: user.email, password: PASSWORD }, request())).toEqual({
      status: "invalid",
    });
    await changing;
    expect((await lastEntry("login_failed")).errorCode).toBe("PASSWORD_CHANGED");
    expect(await ownerDb.$count(schema.authSessions, eq(schema.authSessions.userId, user.id))).toBe(0);
  });

  it("lets the owner reset a person's 2FA: every device signed out, the next sign-in enrols again", async () => {
    const owner = await person();
    const user = await person();
    const { cookies } = await signedIn(user);
    const result = await resetTwoFactor(
      ownerDb,
      { actorType: "user", actorId: owner.id, actorRole: "owner", channel: "web" },
      user.id,
      "owner",
    );
    expect(result).toEqual({ status: "ok", name: user.name, endedSessions: 1 });
    expect(await getCurrentSession(deps, request(cookies))).toBeNull();
    const [account] = await ownerDb.select().from(schema.users).where(eq(schema.users.id, user.id));
    expect(account.totpEnabled).toBe(false);
    expect(await ownerDb.$count(schema.authBackupCodes, eq(schema.authBackupCodes.userId, user.id))).toBe(0);
    expect(await lastEntry("two_factor_reset")).toMatchObject({ entityId: user.id, result: "ok" });
    const next = await passwordStep(user);
    expect((await secondFactorState(deps, request(next))).status).toBe("enrol");
  });
});

describe("journal", () => {
  it("stays an unbroken chain after all of the above", async () => {
    const check = await verifyAuditChain(ownerDb);
    expect(check.ok).toBe(true);
  });
});

/** The cookies a browser holds after a sign-in: the session and, since B-09b, the device. */
function browser(...lists: CookieToSet[][]): CookieToSet[] {
  const jar = new Map<string, CookieToSet>();
  for (const list of lists) for (const c of list) jar.set(c.name, c);
  return [...jar.values()];
}

/** A full sign-in from a browser that already holds `jar` (e.g. its device cookie). */
async function signInFrom(user: { id: string; email: string }, jar: CookieToSet[] = []) {
  const result = await signIn(deps, { email: user.email, password: PASSWORD }, request(jar));
  if (result.status !== "second_factor") throw new Error(`sign-in failed: ${result.status}`);
  const withSession = browser(jar, result.cookies);
  const state = await secondFactorState(deps, request(withSession));
  const done = await completeSecondFactor(user.id, withSession);
  return { state, done, cookies: browser(withSession, done.cookies) };
}

async function entriesFor(userId: string, action: string) {
  return ownerDb
    .select()
    .from(schema.auditEvents)
    .where(and(eq(schema.auditEvents.action, action), eq(schema.auditEvents.entityId, userId)));
}

describe("new device (B-09b)", () => {
  it("records the first browser quietly, knows it again, and flags another one", async () => {
    const user = await person();
    const first = await signInFrom(user);
    expect(first.state).toMatchObject({ status: "enrol", newDevice: false });
    expect(first.done.newDevice).toBeNull();
    const device = first.cookies.find((c) => c.name === "__Host-cp.device")!;
    expect(device.options).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax" });
    expect(device.options.maxAge).toBe(400 * 24 * 60 * 60);
    const rows = await ownerDb
      .select()
      .from(schema.authDevices)
      .where(eq(schema.authDevices.userId, user.id));
    expect(rows).toHaveLength(1);
    // Only the hash is stored.
    expect(rows[0].tokenHash).not.toContain(device.value);

    const again = await signInFrom(user, [device]);
    expect(again.state).toMatchObject({ status: "verify", newDevice: false });
    expect(again.done.newDevice).toBeNull();
    expect(await entriesFor(user.id, "new_device")).toHaveLength(0);

    const other = await signInFrom(user);
    expect(other.state).toMatchObject({ status: "verify", newDevice: true });
    expect(other.done.newDevice).toMatchObject({
      userId: user.id,
      name: user.name,
      role: "manager",
      label: "",
    });
    const [entry] = await entriesFor(user.id, "new_device");
    expect(entry.summaryRu).toContain(user.name);
    expect(
      await ownerDb.select().from(schema.authDevices).where(eq(schema.authDevices.userId, user.id)),
    ).toHaveLength(2);
  });

  it("keeps one browser known for two people who share it, and replaces a value it never issued", async () => {
    const ana = await person();
    const bia = await person();
    const own = await signInFrom(ana);
    const device = own.cookies.find((c) => c.name === "__Host-cp.device")!;
    await signInFrom(ana); // a second browser, so the shared one would be "new" if forgotten
    // Bia's first device: nothing to compare with, and the browser keeps its value.
    const shared = await signInFrom(bia, [device]);
    expect(shared.done.newDevice).toBeNull();
    expect(shared.cookies.find((c) => c.name === "__Host-cp.device")!.value).toBe(device.value);
    // Ana again on the shared computer: still known.
    const back = await signInFrom(ana, [device]);
    expect(back.state).toMatchObject({ newDevice: false });
    expect(back.done.newDevice).toBeNull();

    // A well-formed value the server never issued (planted) is replaced and reported as new.
    const planted = { ...device, value: randomBytes(32).toString("base64url") };
    const odd = await signInFrom(ana, [planted]);
    expect(odd.done.newDevice).not.toBeNull();
    expect(odd.cookies.find((c) => c.name === "__Host-cp.device")!.value).not.toBe(planted.value);
  });

  it("queues the message for every active owner (B-32b)", async () => {
    const [owner] = await ownerDb
      .insert(schema.users)
      .values({
        name: "Dono Teste",
        email: `dono${++seq}@casaprumo.example`,
        role: "owner",
        locale: "pt-BR",
        status: "active",
      })
      .returning();
    // 23:30 in São Paulo: inside the default quiet hours (21:00–07:00).
    const at = new Date("2026-12-21T23:30:00-03:00");
    const queued = await notifyNewDevice(deps.db, {
      userId: owner.id,
      name: "Pessoa Teste",
      role: "installer",
      label: "Chrome · Android",
      ip: "203.0.113.5",
      at,
    });
    expect(queued).toBeGreaterThanOrEqual(1);
    const [row] = await ownerDb
      .select()
      .from(schema.notificationOutbox)
      .where(
        and(
          eq(schema.notificationOutbox.userId, owner.id),
          eq(schema.notificationOutbox.eventType, "newDeviceLogin"),
        ),
      );
    expect(row.entityId).toBe(`${owner.id}:${at.toISOString()}`);
    // A security alert: urgent by default, so it goes at once even in quiet hours.
    expect(row.urgent).toBe(true);
    expect(row.dueAt.getTime()).toBe(at.getTime());
    expect((row.texts as Record<string, string>)["pt-BR"]).toContain("Pessoa Teste (instalador)");
    await ownerDb.delete(schema.notificationOutbox).where(eq(schema.notificationOutbox.userId, owner.id));
  });
});

describe("own devices (B-09b)", () => {
  it("lists the person's signed-in browsers, this one first, without half-open ones", async () => {
    const user = await person();
    const a = await signInFrom(user);
    const b = await signInFrom(user);
    // Password typed, code still owed: not a device yet.
    await signIn(deps, { email: user.email, password: PASSWORD }, request());
    const list = (await listOwnSessions(deps, request(b.cookies)))!;
    expect(list).toHaveLength(2);
    expect(list[0].current).toBe(true);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    expect(list.every((s) => s.ip?.startsWith("203.0.113."))).toBe(true);
    expect(await listOwnSessions(deps, request())).toBeNull();
    void a;
  });

  it("signs one other browser out, never someone else's", async () => {
    const user = await person();
    const stranger = await person();
    const a = await signInFrom(user);
    const b = await signInFrom(user);
    const theirs = await signInFrom(stranger);
    const [theirSession] = (await listOwnSessions(deps, request(theirs.cookies)))!;
    expect(await endOwnSession(deps, request(a.cookies), theirSession.id)).toEqual({ status: "not_found" });
    expect(await getCurrentSession(deps, request(theirs.cookies))).not.toBeNull();

    const current = (await listOwnSessions(deps, request(a.cookies)))!;
    const other = current.find((s) => !s.current)!;
    expect(await endOwnSession(deps, request(a.cookies), current.find((s) => s.current)!.id)).toEqual({
      status: "not_found",
    });
    expect(await endOwnSession(deps, request(a.cookies), other.id)).toEqual({ status: "ok", ended: 1 });
    expect(await getCurrentSession(deps, request(b.cookies))).toBeNull();
    expect(await getCurrentSession(deps, request(a.cookies))).not.toBeNull();
    expect(await entriesFor(user.id, "session_ended")).toHaveLength(1);
    expect(await endOwnSession(deps, request(), other.id)).toEqual({ status: "signed_out" });
  });

  it("signs every other browser out, half-open ones too, and keeps this one", async () => {
    const user = await person();
    const a = await signInFrom(user);
    const b = await signInFrom(user);
    const c = await signInFrom(user);
    const half = await signIn(deps, { email: user.email, password: PASSWORD }, request());
    expect(half.status).toBe("second_factor");
    expect(await endOtherSessions(deps, request(a.cookies))).toEqual({ status: "ok", ended: 3 });
    for (const gone of [b, c]) expect(await getCurrentSession(deps, request(gone.cookies))).toBeNull();
    expect(await getCurrentSession(deps, request(a.cookies))).not.toBeNull();
    const [entry] = await entriesFor(user.id, "session_ended");
    expect(entry.summaryRu).toContain("завершено сеансов: 3");
  });
});

describe("password change in Settings (B-09b)", () => {
  const NEW = "outra-senha-bem-forte";

  it("refuses a wrong current password, journals it, and changes nothing", async () => {
    const user = await person();
    const a = await signInFrom(user);
    const b = await signInFrom(user);
    expect(
      await changeOwnPassword(deps, request(a.cookies), { current: "errada-errada", next: NEW, code: "" }),
    ).toEqual({
      status: "wrong_password",
    });
    const [entry] = await entriesFor(user.id, "password_change_failed");
    expect(entry.errorCode).toBe("INVALID_CREDENTIALS");
    expect(JSON.stringify(entry)).not.toContain("errada-errada");
    expect(await getCurrentSession(deps, request(b.cookies))).not.toBeNull();
    expect(
      await changeOwnPassword(deps, request(a.cookies), { current: PASSWORD, next: "curta", code: "" }),
    ).toEqual({
      status: "weak_password",
    });
    expect(
      await changeOwnPassword(deps, request(a.cookies), { current: PASSWORD, next: PASSWORD, code: "" }),
    ).toEqual({
      status: "same_password",
    });
    expect(await changeOwnPassword(deps, request(), { current: PASSWORD, next: NEW, code: "" })).toEqual({
      status: "signed_out",
    });
  });

  it("stores the new password, signs every other browser out and keeps this one", async () => {
    const user = await person();
    const a = await signInFrom(user);
    const b = await signInFrom(user);
    await requestPasswordReset(deps, { email: user.email }, request());
    expect(
      await changeOwnPassword(deps, request(a.cookies), {
        current: PASSWORD,
        next: NEW,
        code: await phoneCode(user.id),
      }),
    ).toEqual({
      status: "ok",
      ended: 1,
    });
    expect(await getCurrentSession(deps, request(a.cookies))).not.toBeNull();
    expect(await getCurrentSession(deps, request(b.cookies))).toBeNull();
    // The reset link asked for before the change no longer works.
    const links = await ownerDb
      .select()
      .from(schema.authVerifications)
      .where(eq(schema.authVerifications.value, user.id));
    expect(links).toHaveLength(0);
    expect((await signIn(deps, { email: user.email, password: PASSWORD }, request())).status).toBe("invalid");
    expect((await signIn(deps, { email: user.email, password: NEW }, request())).status).toBe(
      "second_factor",
    );
    const [entry] = await entriesFor(user.id, "password_changed");
    expect(entry.summaryRu).toContain("завершено сеансов на других устройствах: 1");
    expect(JSON.stringify(entry)).not.toContain(NEW);
  });

  it("stops after 10 wrong current passwords in 15 minutes", async () => {
    const user = await person();
    const a = await signInFrom(user);
    for (let i = 0; i < 10; i += 1)
      expect(
        (
          await changeOwnPassword(deps, request(a.cookies), {
            current: `errada-${i}-xx`,
            next: NEW,
            code: "",
          })
        ).status,
      ).toBe("wrong_password");
    expect(
      await changeOwnPassword(deps, request(a.cookies), {
        current: PASSWORD,
        next: NEW,
        code: await phoneCode(user.id),
      }),
    ).toEqual({
      status: "rate_limited",
    });
    const refused = await entriesFor(user.id, "password_change_failed");
    expect(refused.filter((e) => e.errorCode === "ACCOUNT_RATE_LIMITED")).toHaveLength(1);
  });

  it("asks the authenticator code again: a wrong one is refused and journalled, nothing changes", async () => {
    const user = await person();
    const a = await signInFrom(user);
    const b = await signInFrom(user);
    for (const code of ["", "000000", "abc", "1".repeat(200)])
      expect(
        await changeOwnPassword(deps, request(a.cookies), { current: PASSWORD, next: NEW, code }),
      ).toEqual({
        status: "wrong_code",
      });
    const failed = await entriesFor(user.id, "password_change_failed");
    expect(failed.every((e) => e.errorCode === "TWO_FACTOR_INVALID")).toBe(true);
    expect(failed).toHaveLength(4);
    expect(JSON.stringify(failed)).not.toContain("000000");
    expect(await getCurrentSession(deps, request(b.cookies))).not.toBeNull();
    expect((await signIn(deps, { email: user.email, password: PASSWORD }, request())).status).toBe(
      "second_factor",
    );
    expect(await entriesFor(user.id, "password_changed")).toHaveLength(0);
  });

  it("refuses the code that was already used to sign in (a code works once)", async () => {
    const user = await person();
    const a = await signInFrom(user);
    // The code the phone shows now, which the sign-in above has just used up.
    const used = totpCode(base32Decode(phones.get(user.id)!)!, totpStep(Date.now()));
    expect(
      await changeOwnPassword(deps, request(a.cookies), { current: PASSWORD, next: NEW, code: used }),
    ).toEqual({ status: "wrong_code" });
    const code = await phoneCode(user.id);
    expect(await changeOwnPassword(deps, request(a.cookies), { current: PASSWORD, next: NEW, code })).toEqual(
      {
        status: "ok",
        ended: 0,
      },
    );
    // And the same code cannot change it again.
    expect(
      await changeOwnPassword(deps, request(a.cookies), { current: NEW, next: `${NEW}-2`, code }),
    ).toEqual({ status: "wrong_code" });
  });

  it("takes an unused backup code once, and journals how many are left", async () => {
    const user = await person();
    const first = await signInFrom(user);
    const codes = first.done.backupCodes!;
    expect(
      await changeOwnPassword(deps, request(first.cookies), { current: PASSWORD, next: NEW, code: codes[0] }),
    ).toEqual({ status: "ok", ended: 0 });
    const [entry] = await entriesFor(user.id, "password_changed");
    expect(entry.summaryRu).toContain("осталось кодов: 9");
    expect(JSON.stringify(entry)).not.toContain(codes[0]);
    expect(
      await changeOwnPassword(deps, request(first.cookies), { current: NEW, next: PASSWORD, code: codes[0] }),
    ).toEqual({ status: "wrong_code" });
  });

  it("counts wrong codes in the same window as the sign-in screen", async () => {
    const user = await person();
    const a = await signInFrom(user);
    for (let i = 0; i < 10; i += 1)
      expect(
        (await changeOwnPassword(deps, request(a.cookies), { current: PASSWORD, next: NEW, code: "000000" }))
          .status,
      ).toBe("wrong_code");
    expect(
      await changeOwnPassword(deps, request(a.cookies), {
        current: PASSWORD,
        next: NEW,
        code: await phoneCode(user.id),
      }),
    ).toEqual({ status: "rate_limited" });
    // The sign-in screen is in the same window: no extra guesses there either.
    const half = await signIn(deps, { email: user.email, password: PASSWORD }, request());
    expect(half.status).toBe("second_factor");
    if (half.status !== "second_factor") return;
    expect(await submitSecondFactor(deps, { code: await phoneCode(user.id) }, request(half.cookies))).toEqual(
      { status: "rate_limited" },
    );
  });
});

describe("re-authentication before a dangerous step (B-43b)", () => {
  const STEP = "установка обновления";

  it("passes with the password and a code, which works once", async () => {
    const user = await person();
    const a = await signInFrom(user);
    const code = await phoneCode(user.id);
    const first = await confirmIdentity(deps, request(a.cookies), { password: PASSWORD, code }, STEP);
    expect(first.status).toBe("ok");
    if (first.status !== "ok") return;
    expect(first.current.userId).toBe(user.id);
    expect(await deps.db.transaction((tx) => first.useUp(tx))).toBe(true);
    // The same code again: matched by nothing (the step moved on), or refused when used up.
    const second = await confirmIdentity(deps, request(a.cookies), { password: PASSWORD, code }, STEP);
    if (second.status === "ok") expect(await deps.db.transaction((tx) => second.useUp(tx))).toBe(false);
    else expect(second.status).toBe("wrong_code");
  });

  it("refuses a wrong password or code, journals it without the typed values, and limits tries", async () => {
    const user = await person();
    const a = await signInFrom(user);
    expect(
      await confirmIdentity(deps, request(a.cookies), { password: "errada-errada", code: "" }, STEP),
    ).toEqual({ status: "wrong_password" });
    expect(
      await confirmIdentity(deps, request(a.cookies), { password: PASSWORD, code: "000000" }, STEP),
    ).toEqual({
      status: "wrong_code",
    });
    expect(await confirmIdentity(deps, request(), { password: PASSWORD, code: "000000" }, STEP)).toEqual({
      status: "signed_out",
    });
    const failed = await entriesFor(user.id, "step_up_failed");
    expect(failed.map((e) => e.errorCode).sort()).toEqual(["INVALID_CREDENTIALS", "TWO_FACTOR_INVALID"]);
    expect(failed[0].summaryRu).toContain(STEP);
    expect(JSON.stringify(failed)).not.toContain("errada-errada");
    for (let i = 0; i < 9; i += 1)
      await confirmIdentity(deps, request(a.cookies), { password: `errada-${i}-xx`, code: "" }, STEP);
    expect(
      await confirmIdentity(
        deps,
        request(a.cookies),
        { password: PASSWORD, code: await phoneCode(user.id) },
        STEP,
      ),
    ).toEqual({ status: "rate_limited" });
  });
});
