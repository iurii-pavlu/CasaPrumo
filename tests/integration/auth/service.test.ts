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

async function signedIn(user: { email: string }, ip?: string) {
  const result = await signIn(deps, { email: user.email, password: PASSWORD }, request([], ip));
  if (result.status !== "ok") throw new Error(`sign-in failed: ${result.status}`);
  return result;
}

beforeEach(() => clearMockOutbox());

describe("sign-in", () => {
  it("signs an active person in, sets a 30-day httpOnly cookie and journals the login", async () => {
    const user = await person();
    const result = await signIn(
      deps,
      { email: `  ${user.email.toUpperCase()} `, password: PASSWORD },
      request([], "203.0.113.200"),
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.userId).toBe(user.id);
    expect(result.role).toBe("manager");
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
    ).toBe("ok");
    await ownerDb.execute(
      sql`update auth_rate_limits set window_start = now() - interval '61 seconds' where key = ${`login:${ip}`}`,
    );
    expect((await signIn(deps, { email: user.email, password: PASSWORD }, request([], ip))).status).toBe(
      "ok",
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
    const again = await signIn(deps, { email: user.email, password: PASSWORD }, request(first.cookies));
    expect(again.status).toBe("ok");
    if (again.status !== "ok") return;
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
      "ok",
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

describe("journal", () => {
  it("stays an unbroken chain after all of the above", async () => {
    const check = await verifyAuditChain(ownerDb);
    expect(check.ok).toBe(true);
  });
});
