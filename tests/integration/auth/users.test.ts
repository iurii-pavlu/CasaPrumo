import { randomBytes, randomUUID as randomUuid } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Database } from "@/db/client";
import * as schema from "@/db/schema";
import type { InviteInput } from "@/features/settings/users-logic";
import { verifyAuditChain, withAudit, type AuditContext } from "@/server/audit";
import { createTelegramLink, processTelegramUpdate, TelegramMockAdapter } from "@/server/telegram";
import { startUpdate } from "@/server/telegram/testing";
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
  changeUserRole,
  deactivateUser,
  endAllStaffSessions,
  endStaffSession,
  inviteUser,
  listStaffDevices,
  listUsers,
  reactivateUser,
  renewInvitation,
  resetStaffTwoFactor,
  UsersError,
  type UsersActor,
} from "@/server/users";
import { listPermissions, restoreDefaultPermissions, setPermission } from "@/server/users/permissions";
import { loadPermissionMatrix, pagesOf } from "@/server/access/matrix";
import { rolePermissionRows } from "@/lib/permissions";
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

async function journalCount(action: string) {
  const rows = await ownerDb
    .select({ seq: schema.auditEvents.seq })
    .from(schema.auditEvents)
    .where(eq(schema.auditEvents.action, action));
  return rows.length;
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

/** A session row as a sign-in leaves it: complete (code given) unless `halfOpen`. */
async function sessionFor(userId: string, userAgent: string, halfOpen = false) {
  const [row] = await ownerDb
    .insert(schema.authSessions)
    .values({
      token: randomBytes(24).toString("base64url"),
      userId,
      expiresAt: new Date(Date.now() + 3_600_000),
      ipAddress: "203.0.113.55",
      userAgent,
      twoFactorAt: halfOpen ? null : new Date(),
    })
    .returning();
  return row;
}

const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

describe("the owner's 2FA reset and staff devices (B-12b)", () => {
  it("resets a staff member's 2FA: app, backup codes and sessions gone, the next sign-in enrols again", async () => {
    const input = draft({ role: "installer" });
    const { user, cookies } = await invitedAndSignedIn(input);
    expect((await userRow(user.id)).totpEnabled).toBe(true);

    expect(await resetStaffTwoFactor(deps.db, context(), owner, user.id)).toEqual({ endedSessions: 1 });
    expect(await getCurrentSession(deps, request(cookies))).toBeNull();
    expect((await userRow(user.id)).totpEnabled).toBe(false);
    for (const table of [schema.authTwoFactor, schema.authBackupCodes, schema.authSessions])
      expect(await ownerDb.select().from(table).where(eq(table.userId, user.id))).toHaveLength(0);
    const entry = await lastEntry("two_factor_reset");
    expect(entry).toMatchObject({ section: "auth", entityId: user.id, actorId: owner.id });
    expect(entry.summaryRu).toContain("владельцем");

    const signed = await signIn(deps, { email: input.email, password: PASSWORD }, request());
    expect(signed.status).toBe("second_factor");
    if (signed.status !== "second_factor") return;
    expect((await secondFactorState(deps, request(signed.cookies))).status).toBe("enrol");
  });

  it("never resets or signs out an owner from the panel, nor the owner themselves; only the owner may", async () => {
    const [other] = await ownerDb
      .insert(schema.users)
      .values({ name: "Sócia", email: `socia${++seq}@casaprumo.example`, role: "owner", status: "active" })
      .returning();
    const ownerSession = await sessionFor(other.id, CHROME_WINDOWS);
    for (const id of [other.id, owner.id])
      await expect(resetStaffTwoFactor(deps.db, context(), owner, id)).rejects.toMatchObject({
        code: "NOT_ALLOWED",
      });
    await expect(endAllStaffSessions(deps.db, context(), owner, other.id)).rejects.toMatchObject({
      code: "NOT_ALLOWED",
    });
    await expect(endStaffSession(deps.db, context(), owner, ownerSession.id)).rejects.toMatchObject({
      code: "NOT_ALLOWED",
    });
    expect(
      await ownerDb.select().from(schema.authSessions).where(eq(schema.authSessions.id, ownerSession.id)),
    ).toHaveLength(1);

    const { user } = await inviteUser(deps.db, context(), owner, draft(), env.baseUrl);
    await expect(resetStaffTwoFactor(deps.db, context(), owner, randomUuid())).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    for (const role of ["manager", "installer", "contractor", "accountant"] as const) {
      const actor = { id: user.id, role };
      await expect(resetStaffTwoFactor(deps.db, context(), actor, user.id)).rejects.toBeInstanceOf(
        UsersError,
      );
      await expect(listStaffDevices(deps.db, actor)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(endAllStaffSessions(deps.db, context(), actor, user.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
  });

  it("lists staff devices only, and signs one or every device out with a journal entry", async () => {
    const { user } = await inviteUser(deps.db, context(), owner, draft({ role: "manager" }), env.baseUrl);
    const phone = await sessionFor(
      user.id,
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
    );
    const pc = await sessionFor(user.id, CHROME_WINDOWS);
    const halfOpen = await sessionFor(user.id, CHROME_WINDOWS, true);
    const ownSession = await sessionFor(owner.id, CHROME_WINDOWS);

    const listed = (await listStaffDevices(deps.db, owner)).filter((d) => d.userId === user.id);
    expect(listed.map((d) => d.id).sort()).toEqual([phone.id, pc.id].sort());
    expect(listed.find((d) => d.id === pc.id)).toMatchObject({
      label: "Chrome · Windows",
      ip: "203.0.113.55",
    });
    expect((await listStaffDevices(deps.db, owner)).some((d) => d.id === ownSession.id)).toBe(false);

    expect(await endStaffSession(deps.db, context(), owner, phone.id)).toEqual({ ended: 1 });
    expect((await lastEntry("session_ended")).summaryRu).toContain("Владелец завершил сеанс");
    await expect(endStaffSession(deps.db, context(), owner, phone.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await endAllStaffSessions(deps.db, context(), owner, user.id)).toEqual({ ended: 2 });
    expect((await lastEntry("session_ended")).summaryRu).toContain("завершено сеансов: 2");
    const left = await ownerDb
      .select()
      .from(schema.authSessions)
      .where(eq(schema.authSessions.userId, user.id));
    expect(left).toHaveLength(0);
    expect(halfOpen.id).toBeTruthy();
    expect(
      await ownerDb.select().from(schema.authSessions).where(eq(schema.authSessions.id, ownSession.id)),
    ).toHaveLength(1);
  });

  it("deactivation also forgets remembered browsers and unlinks the person's Telegram", async () => {
    const { user } = await invitedAndSignedIn(draft({ role: "installer" }));
    expect(
      await ownerDb.select().from(schema.authDevices).where(eq(schema.authDevices.userId, user.id)),
    ).toHaveLength(1);
    const [chat] = await ownerDb
      .insert(schema.telegramRecipients)
      .values({ kind: "user", userId: user.id, chatId: 700_000 + seq })
      .returning();
    await ownerDb.insert(schema.telegramLinks).values({
      kind: "user",
      userId: user.id,
      codeHash: randomBytes(32).toString("hex"),
      createdBy: owner.id,
      expiresAt: new Date(Date.now() + 900_000),
    });

    await deactivateUser(deps.db, context(), owner, user.id);
    expect(
      await ownerDb.select().from(schema.authDevices).where(eq(schema.authDevices.userId, user.id)),
    ).toHaveLength(0);
    const [unlinked] = await ownerDb
      .select()
      .from(schema.telegramRecipients)
      .where(eq(schema.telegramRecipients.id, chat.id));
    expect(unlinked.unlinkedAt).not.toBeNull();
    expect(unlinked.unlinkedBy).toBe(owner.id);
    expect(
      await ownerDb.select().from(schema.telegramLinks).where(eq(schema.telegramLinks.userId, user.id)),
    ).toHaveLength(0);
    expect((await lastEntry("user_deactivated")).summaryRu).toContain("Telegram отвязан");
  });

  it("a Telegram /start racing a deactivation never leaves the person's chat linked (B-31)", async () => {
    const bot = new TelegramMockAdapter({ log: () => {} });
    for (let round = 0; round < 5; round++) {
      const { user } = await inviteUser(deps.db, context(), owner, draft({ role: "installer" }), env.baseUrl);
      await ownerDb.update(schema.users).set({ status: "active" }).where(eq(schema.users.id, user.id));
      const link = await withAudit(deps.db, context(), (tx, audit) =>
        createTelegramLink(tx, audit, owner.id, { kind: "user", userId: user.id }, bot),
      );
      const code = new URL(link.url).searchParams.get("start")!;
      const [started] = await Promise.all([
        processTelegramUpdate(deps.db, bot, startUpdate({ chatId: 710_000 + seq, code })),
        deactivateUser(deps.db, context(), owner, user.id),
      ]);
      expect(started.handled).toBe(true);
      const active = await ownerDb
        .select()
        .from(schema.telegramRecipients)
        .where(
          and(eq(schema.telegramRecipients.userId, user.id), isNull(schema.telegramRecipients.unlinkedAt)),
        );
      expect(active).toHaveLength(0);
      expect((await userRow(user.id)).status).toBe("inactive");
      // Reactivated later, the old code still links nothing.
      await reactivateUser(deps.db, context(), owner, user.id);
      const again = await processTelegramUpdate(deps.db, bot, startUpdate({ chatId: 720_000 + seq, code }));
      expect(again.linked).toBeNull();
    }
  });
});

describe("role, position and contractor work (B-12c)", () => {
  /** An unfinished visit of `installerId`: a city, a client, an order with the installer, a job. */
  async function openJob(installerId: string) {
    const city = (
      await ownerDb.execute<{ id: string }>(
        sql`insert into cities (code, slug, name) values ('BLU', ${`cidade-${++seq}`}, 'Blumenau') on conflict (code) do update set name = excluded.name returning id`,
      )
    ).rows[0].id;
    const client = (
      await ownerDb.execute<{ id: string }>(
        sql`insert into clients (name, phone_e164, city_id) values ('Cliente', '+5547999990000', ${city}) returning id`,
      )
    ).rows[0].id;
    const order = (
      await ownerDb.execute<{ id: string }>(
        sql`insert into orders (client_id, city_id, title) values (${client}, ${city}, 'Cortina') returning id`,
      )
    ).rows[0].id;
    await ownerDb.execute(
      sql`insert into order_installers (order_id, user_id) values (${order}, ${installerId})`,
    );
    return (
      await ownerDb.execute<{ id: string }>(
        sql`insert into jobs (order_id, installer_id) values (${order}, ${installerId}) returning id`,
      )
    ).rows[0].id;
  }

  it("changes role, position and work in one journalled step; the next request sees the new role", async () => {
    const { user, cookies } = await invitedAndSignedIn(
      draft({ role: "contractor", contractorWork: ["ads"] }),
    );
    expect(
      await changeUserRole(deps.db, context(), owner, user.id, {
        role: "manager",
        position: "Atendimento",
        contractorWork: [],
      }),
    ).toEqual({ changed: true });
    const row = await userRow(user.id);
    expect(row).toMatchObject({ role: "manager", position: "Atendimento", contractorWork: [] });
    const entry = await lastEntry("user_role_changed");
    expect(entry.entityId).toBe(user.id);
    expect(entry.summaryRu).toContain("роль Подрядчик → Менеджер");
    expect(entry.diff).toMatchObject({ before: { role: "contractor" }, after: { role: "manager" } });
    // Read from users on every request: the session stays and carries the new role.
    expect((await getCurrentSession(deps, request(cookies)))?.role).toBe("manager");

    const before = await ownerDb.select({ n: sql<number>`count(*)::int` }).from(schema.auditEvents);
    expect(
      await changeUserRole(deps.db, context(), owner, user.id, {
        role: "manager",
        position: "Atendimento",
        contractorWork: [],
      }),
    ).toEqual({ changed: false });
    const after = await ownerDb.select({ n: sql<number>`count(*)::int` }).from(schema.auditEvents);
    expect(after[0].n).toBe(before[0].n);
  });

  it("gives a contractor their work and takes it away with the role", async () => {
    const { user } = await inviteUser(deps.db, context(), owner, draft(), env.baseUrl);
    await changeUserRole(deps.db, context(), owner, user.id, {
      role: "contractor",
      position: "Vídeos",
      contractorWork: ["ads", "content"],
    });
    expect((await userRow(user.id)).contractorWork).toEqual(["ads", "content"]);
    await changeUserRole(deps.db, context(), owner, user.id, {
      role: "accountant",
      position: "Contador",
      contractorWork: [],
    });
    expect(await userRow(user.id)).toMatchObject({ role: "accountant", contractorWork: [] });
  });

  it("refuses the owner role, owners, the owner themselves, a deactivated person, bad work and non-owners", async () => {
    const { user } = await inviteUser(deps.db, context(), owner, draft(), env.baseUrl);
    const code = async (work: Promise<unknown>) => {
      try {
        await work;
        return null;
      } catch (error) {
        return error instanceof UsersError ? error.code : String(error);
      }
    };
    const manager = { role: "manager" as const, position: "Gerente", contractorWork: [] };
    expect(
      await code(changeUserRole(deps.db, context(), owner, user.id, { ...manager, role: "owner" as never })),
    ).toBe("INVALID");
    expect(
      await code(changeUserRole(deps.db, context(), owner, user.id, { ...manager, role: "contractor" })),
    ).toBe("INVALID");
    expect(
      await code(changeUserRole(deps.db, context(), owner, user.id, { ...manager, contractorWork: ["ads"] })),
    ).toBe("INVALID");
    expect(await code(changeUserRole(deps.db, context(), owner, owner.id, manager))).toBe("NOT_ALLOWED");
    const [otherOwner] = await ownerDb
      .insert(schema.users)
      .values({ name: "Sócio", email: `socio${++seq}@casaprumo.example`, role: "owner", status: "active" })
      .returning();
    expect(await code(changeUserRole(deps.db, context(), owner, otherOwner.id, manager))).toBe("NOT_ALLOWED");
    expect(
      await code(changeUserRole(deps.db, context(), { id: user.id, role: "manager" }, user.id, manager)),
    ).toBe("FORBIDDEN");
    expect(await code(changeUserRole(deps.db, context(), owner, randomUuid(), manager))).toBe("NOT_FOUND");
    await deactivateUser(deps.db, context(), owner, user.id);
    expect(
      await code(changeUserRole(deps.db, context(), owner, user.id, { ...manager, position: "Outra" })),
    ).toBe("NOT_ALLOWED");
  });

  it("keeps an installer with an unfinished visit an installer until it is finished", async () => {
    const { user } = await inviteUser(
      deps.db,
      context(),
      owner,
      draft({ role: "installer", position: "Montador" }),
      env.baseUrl,
    );
    const job = await openJob(user.id);
    const toManager = { role: "manager" as const, position: "Gerente", contractorWork: [] };
    await expect(changeUserRole(deps.db, context(), owner, user.id, toManager)).rejects.toMatchObject({
      code: "OPEN_JOBS",
    });
    // Another position as an installer is fine.
    expect(
      await changeUserRole(deps.db, context(), owner, user.id, {
        role: "installer",
        position: "Montador líder",
        contractorWork: [],
      }),
    ).toEqual({ changed: true });
    await ownerDb.execute(sql`update jobs set started_at = now(), finished_at = now() where id = ${job}`);
    expect(await changeUserRole(deps.db, context(), owner, user.id, toManager)).toEqual({ changed: true });
  });
});

describe("the role matrix (B-12c)", () => {
  const defaults = rolePermissionRows();
  const cellOfRows = (rows: Awaited<ReturnType<typeof listPermissions>>, role: string, module: string) => {
    const r = rows.find((x) => x.role === role && x.module === module)!;
    return { view: r.canView, edit: r.canEdit, export: r.canExport };
  };

  it("takes a right away and gives it back, journalled; the gates read it at once", async () => {
    expect(await listPermissions(deps.db, owner)).toHaveLength(defaults.length);
    expect(
      await setPermission(deps.db, context(), owner, {
        role: "manager",
        module: "mailing",
        from: { view: true, edit: true, export: false },
        cell: { view: false, edit: false, export: false },
      }),
    ).toEqual({ changed: true });
    const entry = await lastEntry("permissions_changed");
    expect(entry.entityId).toBe("manager:mailing");
    expect(entry.summaryRu).toBe("Права изменены: Менеджер · Рассылки: просмотр, изменение → нет доступа");
    const matrix = await loadPermissionMatrix(deps.db);
    expect(pagesOf(matrix, "manager", [])).not.toContain("mailing");
    expect(cellOfRows(await listPermissions(deps.db, owner), "manager", "mailing")).toEqual({
      view: false,
      edit: false,
      export: false,
    });
    // The same cell again: nothing written.
    expect(
      await setPermission(deps.db, context(), owner, {
        role: "manager",
        module: "mailing",
        from: { view: false, edit: false, export: false },
        cell: { view: false, edit: false, export: false },
      }),
    ).toEqual({ changed: false });
    expect(
      await setPermission(deps.db, context(), owner, {
        role: "manager",
        module: "mailing",
        from: { view: false, edit: false, export: false },
        cell: { view: true, edit: true, export: false },
      }),
    ).toEqual({ changed: true });
    expect(pagesOf(await loadPermissionMatrix(deps.db), "manager", [])).toContain("mailing");
  });

  it("never gives more than PLANNER_DEV §4, never touches the owner or Settings, owner only", async () => {
    const attempt = async (
      change: Omit<Parameters<typeof setPermission>[3], "from">,
      actor: UsersActor = owner,
    ) => {
      try {
        await setPermission(deps.db, context(), actor, { ...change, from: change.cell });
        return null;
      } catch (error) {
        return error instanceof UsersError ? error.code : String(error);
      }
    };
    const all = { view: true, edit: true, export: true };
    expect(
      await attempt({ role: "manager", module: "finance", cell: { view: true, edit: false, export: false } }),
    ).toBe("NOT_ALLOWED");
    expect(await attempt({ role: "accountant", module: "finance", cell: all })).toBe("NOT_ALLOWED");
    expect(
      await attempt({ role: "owner", module: "goals", cell: { view: false, edit: false, export: false } }),
    ).toBe("NOT_ALLOWED");
    expect(await attempt({ role: "manager", module: "settings", cell: all })).toBe("NOT_ALLOWED");
    expect(await attempt({ role: "manager", module: "nope" as never, cell: all })).toBe("INVALID");
    expect(
      await attempt(
        { role: "manager", module: "orders", cell: { view: false, edit: false, export: false } },
        { id: randomUuid(), role: "manager" },
      ),
    ).toBe("FORBIDDEN");
    await expect(listPermissions(deps.db, { id: randomUuid(), role: "accountant" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("puts every cell back to the defaults in one entry; nothing to restore writes nothing", async () => {
    await setPermission(deps.db, context(), owner, {
      role: "accountant",
      module: "finance",
      from: { view: true, edit: false, export: true },
      cell: { view: true, edit: false, export: false },
    });
    await setPermission(deps.db, context(), owner, {
      role: "contractor",
      module: "goals",
      from: { view: true, edit: true, export: false },
      cell: { view: false, edit: false, export: false },
    });
    expect(await restoreDefaultPermissions(deps.db, context(), owner)).toEqual({ restored: 2 });
    const entry = await lastEntry("permissions_restored");
    expect(entry.summaryRu).toContain("изменено ячеек: 2");
    const rows = await listPermissions(deps.db, owner);
    for (const d of defaults)
      expect(cellOfRows(rows, d.role, d.module)).toEqual({
        view: d.canView,
        edit: d.canEdit,
        export: d.canExport,
      });
    expect(await restoreDefaultPermissions(deps.db, context(), owner)).toEqual({ restored: 0 });
  });

  it("refuses a click made on a stale screen instead of giving a right back (review)", async () => {
    const on = { view: true, edit: true, export: false };
    const readOnly = { view: true, edit: false, export: false };
    // Tab A takes edit away from the manager's Mailing.
    await setPermission(deps.db, context(), owner, {
      role: "manager",
      module: "mailing",
      from: on,
      cell: readOnly,
    });
    const entries = await journalCount("permissions_changed");
    // Tab B still shows edit on; its click on view-only edit would store edit again.
    await expect(
      setPermission(deps.db, context(), owner, {
        role: "manager",
        module: "mailing",
        from: on,
        cell: { view: true, edit: true, export: false },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const rows = await listPermissions(deps.db, owner);
    expect(cellOfRows(rows, "manager", "mailing")).toEqual(readOnly);
    expect(await journalCount("permissions_changed")).toBe(entries);
    await restoreDefaultPermissions(deps.db, context(), owner);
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
