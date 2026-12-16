import { randomBytes } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Database } from "@/db/client";
import * as schema from "@/db/schema";
import type { InviteInput } from "@/features/settings/users-logic";
import { verifyAuditChain, type AuditContext } from "@/server/audit";
import type { RealAuthEnv } from "@/server/auth/config";
import { createAuth } from "@/server/auth/instance";
import { acceptInvitation } from "@/server/auth/invitations";
import { hashPassword } from "@/server/auth/password";
import {
  getCurrentSession,
  requestPasswordReset,
  resetPassword,
  signIn,
  storePassword,
  type AuthDeps,
  type CookieToSet,
} from "@/server/auth/service";
import { base32Decode, totpCode, totpStep } from "@/server/auth/totp";
import { secondFactorState, submitSecondFactor } from "@/server/auth/two-factor";
import { clearMockOutbox, mockOutbox } from "@/server/mail";
import { assertAppRole } from "@/server/db";
import {
  deactivateUser,
  inviteUser,
  listUsers,
  reactivateUser,
  renewInvitation,
  UsersError,
  type UsersActor,
} from "@/server/users";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";

// B-12, docs/BACKEND.md §7: the owner's users service and invitation links on a real
// PostgreSQL as the app's own login, in a scratch database dropped at the end (the sign-in
// commits its own transactions and the journal cannot be emptied, by design).

const scratch = `casaprumo_users_${randomBytes(4).toString("hex")}`;
const withDb = (url: string, name: string) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};
const admin = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let ownerDb: Database;
let deps: AuthDeps;
let owner: UsersActor;

const env: RealAuthEnv = {
  appDatabaseUrl: withDb(appDatabaseUrl(), scratch),
  secret: "test-secret-0123456789abcdef0123456789abcdef",
  baseUrl: "https://panel.casaprumo.example",
  masterKey: Buffer.alloc(32, 7),
};
const PASSWORD = "senha-forte-do-convite";

beforeAll(async () => {
  await admin.query(`create database ${scratch}`);
  ownerDb = createDb(withDb(databaseUrl(), scratch), 2);
  await migrate(ownerDb, { migrationsFolder: "drizzle" });
  const db = createDb(env.appDatabaseUrl, 4);
  await assertAppRole(db);
  deps = { db, auth: createAuth(db, env), env };
  const [row] = await ownerDb
    .insert(schema.users)
    .values({ name: "Dono", email: "dono@casaprumo.example", role: "owner", status: "active" })
    .returning();
  owner = { id: row.id, role: "owner" };
}, 60_000);

afterAll(async () => {
  for (const pool of [deps?.db.$client, ownerDb?.$client]) pool?.on("error", () => {});
  await deps?.db.$client.end();
  await ownerDb?.$client.end();
  await admin.query(`drop database if exists ${scratch} with (force)`);
  await admin.end();
});

beforeEach(() => clearMockOutbox());

const context = (): AuditContext => ({
  actorType: "user",
  actorId: owner.id,
  actorRole: "owner",
  channel: "web",
  ip: "203.0.113.9",
});

let seq = 0;
function draft(overrides: Partial<InviteInput> = {}): InviteInput {
  seq += 1;
  return {
    name: `Convidado ${seq}`,
    email: `convidado${seq}@casaprumo.example`,
    role: "manager",
    position: "Gerente",
    locale: "pt-BR",
    contractorWork: [],
    ...overrides,
  };
}

let ipSeq = 0;
function request(cookies: CookieToSet[] = [], ip = `203.0.113.${(ipSeq = (ipSeq % 250) + 1)}`) {
  const headers = new Headers({ "x-forwarded-for": `198.51.100.7, ${ip}`, "user-agent": "Vitest phone" });
  const cookie = cookies
    .filter((c) => c.value)
    .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
    .join("; ");
  if (cookie) headers.set("cookie", cookie);
  return headers;
}

const tokenOf = (link: string) => /#token=([A-Za-z0-9_-]{43})$/.exec(link)?.[1] ?? "";

async function lastEntry(action: string) {
  const [entry] = await ownerDb
    .select()
    .from(schema.auditEvents)
    .where(eq(schema.auditEvents.action, action))
    .orderBy(desc(schema.auditEvents.seq))
    .limit(1);
  return entry;
}

async function userRow(id: string) {
  const [row] = await ownerDb.select().from(schema.users).where(eq(schema.users.id, id));
  return row;
}

/** Invites, accepts and signs the person in with the authenticator: the full first day. */
async function invitedAndSignedIn(input = draft()) {
  const { user, link } = await inviteUser(deps.db, context(), owner, input, env.baseUrl);
  expect(await acceptInvitation(deps, { token: tokenOf(link), password: PASSWORD }, request())).toEqual({
    status: "ok",
  });
  const signed = await signIn(deps, { email: input.email, password: PASSWORD }, request());
  if (signed.status !== "second_factor") throw new Error(signed.status);
  const state = await secondFactorState(deps, request(signed.cookies));
  if (state.status !== "enrol") throw new Error(state.status);
  const code = totpCode(base32Decode(state.secret)!, totpStep(Date.now()));
  const done = await submitSecondFactor(deps, { code }, request(signed.cookies));
  if (done.status !== "ok") throw new Error(done.status);
  return { user, cookies: signed.cookies };
}

describe("invitations", () => {
  it("adds the person as invited, stores only a hash of a 7-day link and mails it", async () => {
    const input = draft();
    const { user, link } = await inviteUser(deps.db, context(), owner, input, env.baseUrl);
    expect(user).toMatchObject({
      email: input.email,
      role: "manager",
      status: "invited",
      totpEnabled: false,
    });
    expect(link).toMatch(/^https:\/\/panel\.casaprumo\.example\/invite#token=[A-Za-z0-9_-]{43}$/);

    const rows = await ownerDb
      .select()
      .from(schema.authVerifications)
      .where(eq(schema.authVerifications.value, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].identifier).toMatch(/^cp-invite:[0-9a-f]{64}$/);
    expect(rows[0].identifier).not.toContain(tokenOf(link));
    const days = (rows[0].expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    expect(user.inviteExpiresAt).toBe(rows[0].expiresAt.toISOString());

    const [mail] = mockOutbox();
    expect(mail).toMatchObject({ to: input.email, kind: "invitation" });
    expect(mail.text).toContain(link);

    const entry = await lastEntry("user_invited");
    expect(entry).toMatchObject({ section: "settings", entityId: user.id, actorId: owner.id });
    expect(JSON.stringify(entry)).not.toContain(tokenOf(link));
    expect(JSON.stringify(entry)).not.toContain(input.email);
  });

  it("refuses a taken address whatever the case, the owner role and anyone but the owner", async () => {
    const input = draft();
    await inviteUser(deps.db, context(), owner, input, env.baseUrl);
    await expect(
      inviteUser(deps.db, context(), owner, { ...draft(), email: input.email.toUpperCase() }, env.baseUrl),
    ).rejects.toMatchObject({ code: "EMAIL_TAKEN" });
    await expect(
      inviteUser(deps.db, context(), owner, draft({ role: "owner" as never }), env.baseUrl),
    ).rejects.toMatchObject({ code: "INVALID" });
    await expect(
      inviteUser(deps.db, context(), owner, draft({ contractorWork: ["ads"] }), env.baseUrl),
    ).rejects.toMatchObject({ code: "INVALID" });
    for (const role of ["manager", "installer", "contractor", "accountant"] as const) {
      await expect(
        inviteUser(deps.db, context(), { id: owner.id, role }, draft(), env.baseUrl),
      ).rejects.toBeInstanceOf(UsersError);
      await expect(listUsers(deps.db, { id: owner.id, role })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("keeps a contractor's work", async () => {
    const { user } = await inviteUser(
      deps.db,
      context(),
      owner,
      draft({ role: "contractor", contractorWork: ["content"] }),
      env.baseUrl,
    );
    expect((await userRow(user.id)).contractorWork).toEqual(["content"]);
  });

  it("accepting sets the password once and makes the person active; sign-in then enrols the phone", async () => {
    const input = draft();
    const { user, link } = await inviteUser(deps.db, context(), owner, input, env.baseUrl);
    // An invited person cannot sign in before accepting.
    expect((await signIn(deps, { email: input.email, password: PASSWORD }, request())).status).toBe(
      "invalid",
    );

    expect(await acceptInvitation(deps, { token: tokenOf(link), password: PASSWORD }, request())).toEqual({
      status: "ok",
    });
    expect((await userRow(user.id)).status).toBe("active");
    expect(await lastEntry("invite_accepted")).toMatchObject({ section: "auth", entityId: user.id });
    // Used up.
    expect(
      await acceptInvitation(deps, { token: tokenOf(link), password: "outra-senha-forte" }, request()),
    ).toEqual({
      status: "invalid_token",
    });
    const signed = await signIn(deps, { email: input.email, password: PASSWORD }, request());
    expect(signed.status).toBe("second_factor");
    if (signed.status !== "second_factor") return;
    expect((await secondFactorState(deps, request(signed.cookies))).status).toBe("enrol");
  });

  it("one link accepted twice at once: one acceptance wins, the other is refused", async () => {
    const { user, link } = await inviteUser(deps.db, context(), owner, draft(), env.baseUrl);
    const token = tokenOf(link);
    const results = await Promise.all([
      acceptInvitation(deps, { token, password: PASSWORD }, request()),
      acceptInvitation(deps, { token, password: "outra-senha-forte" }, request()),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["invalid_token", "ok"]);
    expect((await userRow(user.id)).status).toBe("active");
  });

  it("an acceptance racing a deactivation never fails and leaves the person inactive", async () => {
    for (let round = 0; round < 5; round++) {
      const { user, link } = await inviteUser(deps.db, context(), owner, draft(), env.baseUrl);
      const [accepted, deactivated] = await Promise.all([
        acceptInvitation(deps, { token: tokenOf(link), password: PASSWORD }, request()),
        deactivateUser(deps.db, context(), owner, user.id),
      ]);
      expect(["ok", "invalid_token"]).toContain(accepted.status);
      expect(deactivated.endedSessions).toBe(0);
      expect((await userRow(user.id)).status).toBe("inactive");
    }
  });

  it("refuses a short password, a malformed, unknown or expired link", async () => {
    const { user, link } = await inviteUser(deps.db, context(), owner, draft(), env.baseUrl);
    const token = tokenOf(link);
    expect(await acceptInvitation(deps, { token, password: "curta" }, request())).toEqual({
      status: "weak_password",
    });
    expect(await acceptInvitation(deps, { token: "abc", password: PASSWORD }, request())).toEqual({
      status: "invalid_token",
    });
    expect(
      await acceptInvitation(
        deps,
        { token: randomBytes(32).toString("base64url"), password: PASSWORD },
        request(),
      ),
    ).toEqual({ status: "invalid_token" });
    await ownerDb
      .update(schema.authVerifications)
      .set({ expiresAt: sql`now() - interval '1 second'` })
      .where(eq(schema.authVerifications.value, user.id));
    expect(await acceptInvitation(deps, { token, password: PASSWORD }, request())).toEqual({
      status: "invalid_token",
    });
    expect((await userRow(user.id)).status).toBe("invited");
    expect((await listUsers(deps.db, owner)).find((u) => u.id === user.id)?.inviteExpiresAt).toBeNull();
  });

  it("a reset link is not an invitation, and an invitation is not a reset link", async () => {
    const { link } = await inviteUser(deps.db, context(), owner, draft(), env.baseUrl);
    expect(await resetPassword(deps, { token: tokenOf(link), password: PASSWORD }, request())).toEqual({
      status: "invalid_token",
    });
  });

  it("a new link voids the old one, and only an invited person gets one", async () => {
    const { user, link: first } = await inviteUser(deps.db, context(), owner, draft(), env.baseUrl);
    const { link: second } = await renewInvitation(deps.db, context(), owner, user.id, env.baseUrl);
    expect(second).not.toBe(first);
    expect(await lastEntry("invite_renewed")).toMatchObject({ entityId: user.id });
    expect(await acceptInvitation(deps, { token: tokenOf(first), password: PASSWORD }, request())).toEqual({
      status: "invalid_token",
    });
    expect(await acceptInvitation(deps, { token: tokenOf(second), password: PASSWORD }, request())).toEqual({
      status: "ok",
    });
    await expect(renewInvitation(deps.db, context(), owner, user.id, env.baseUrl)).rejects.toMatchObject({
      code: "NOT_ALLOWED",
    });
  });

  it("allows 5 tries a minute per client address", async () => {
    const ip = "203.0.113.251";
    const token = randomBytes(32).toString("base64url");
    const answers = [];
    for (let i = 0; i < 6; i += 1)
      answers.push((await acceptInvitation(deps, { token, password: PASSWORD }, request([], ip))).status);
    expect(answers.slice(0, 5)).toEqual(Array(5).fill("invalid_token"));
    expect(answers[5]).toBe("rate_limited");
  });
});

describe("deactivation and reactivation", () => {
  it("ends every session and open link at once, keeps the row and journals it", async () => {
    const { user, cookies } = await invitedAndSignedIn();
    expect(await getCurrentSession(deps, request(cookies))).not.toBeNull();
    await requestPasswordReset(deps, { email: user.email }, request());

    expect(await deactivateUser(deps.db, context(), owner, user.id)).toEqual({ endedSessions: 1 });
    expect(await getCurrentSession(deps, request(cookies))).toBeNull();
    expect((await userRow(user.id)).status).toBe("inactive");
    expect(
      await ownerDb
        .select()
        .from(schema.authVerifications)
        .where(eq(schema.authVerifications.value, user.id)),
    ).toHaveLength(0);
    expect((await signIn(deps, { email: user.email, password: PASSWORD }, request())).status).toBe("invalid");
    expect(await lastEntry("user_deactivated")).toMatchObject({ section: "settings", entityId: user.id });
    await expect(deactivateUser(deps.db, context(), owner, user.id)).rejects.toMatchObject({
      code: "NOT_ALLOWED",
    });
  });

  it("voids the link of an invited person, who cannot accept it afterwards", async () => {
    const { user, link } = await inviteUser(deps.db, context(), owner, draft(), env.baseUrl);
    await deactivateUser(deps.db, context(), owner, user.id);
    expect(await acceptInvitation(deps, { token: tokenOf(link), password: PASSWORD }, request())).toEqual({
      status: "invalid_token",
    });
  });

  it("never deactivates an owner or the owner themselves", async () => {
    await expect(deactivateUser(deps.db, context(), owner, owner.id)).rejects.toMatchObject({
      code: "NOT_ALLOWED",
    });
    const [second] = await ownerDb
      .insert(schema.users)
      .values({
        name: "Outro dono",
        email: `dono${++seq}@casaprumo.example`,
        role: "owner",
        status: "active",
      })
      .returning();
    await expect(deactivateUser(deps.db, context(), owner, second.id)).rejects.toMatchObject({
      code: "NOT_ALLOWED",
    });
    await expect(
      deactivateUser(deps.db, context(), { id: owner.id, role: "manager" }, second.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      deactivateUser(deps.db, context(), owner, "00000000-0000-4000-8000-000000000000"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("gives access back: active with a password, invited again without one", async () => {
    const { user } = await invitedAndSignedIn();
    await deactivateUser(deps.db, context(), owner, user.id);
    expect(await reactivateUser(deps.db, context(), owner, user.id)).toEqual({ status: "active" });
    expect((await signIn(deps, { email: user.email, password: PASSWORD }, request())).status).toBe(
      "second_factor",
    );
    expect(await lastEntry("user_reactivated")).toMatchObject({ entityId: user.id });

    const { user: never } = await inviteUser(deps.db, context(), owner, draft(), env.baseUrl);
    await deactivateUser(deps.db, context(), owner, never.id);
    expect(await reactivateUser(deps.db, context(), owner, never.id)).toEqual({ status: "invited" });
    await expect(reactivateUser(deps.db, context(), owner, never.id)).rejects.toMatchObject({
      code: "NOT_ALLOWED",
    });
  });
});

describe("the list", () => {
  it("shows 2FA as on only with a confirmed authenticator, the owner first", async () => {
    const { user } = await invitedAndSignedIn();
    const [flagOnly] = await ownerDb
      .insert(schema.users)
      .values({
        name: "Só a bandeira",
        email: `flag${++seq}@casaprumo.example`,
        role: "installer",
        status: "active",
        totpEnabled: true,
      })
      .returning();
    await storePassword(ownerDb, flagOnly.id, await hashPassword(PASSWORD));
    const list = await listUsers(deps.db, owner);
    expect(list[0].role).toBe("owner");
    expect(list.find((u) => u.id === user.id)?.totpEnabled).toBe(true);
    expect(list.find((u) => u.id === flagOnly.id)?.totpEnabled).toBe(false);
    for (const row of list) expect(Object.keys(row).join(" ")).not.toMatch(/password|secret|token|hash/i);
  });

  it("keeps the journal chain whole", async () => {
    expect((await verifyAuditChain(ownerDb)).ok).toBe(true);
  });
});
