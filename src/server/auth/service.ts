/**
 * Sign-in service (B-08, docs/BACKEND.md §6, §7, §8.1, docs/adr/0008-auth.md).
 * Server actions and, later, API routes call these functions; nothing else
 * signs people in or out.
 *
 * Journal:
 * - `login`: written with `last_login_at` in one transaction right after
 *   Better Auth created (and committed) the session; if that transaction
 *   fails, the session is deleted again and its cookie is never sent. A
 *   crash between the two can leave a session row nobody holds a cookie for.
 * - `login_failed`: a wrong address or password, a refused account, or the
 *   first attempt over the rate limit (later ones in the same minute are not
 *   journalled, so a flood cannot flood the journal).
 * - `logout`, `password_reset_requested`, `password_reset`: the change and its
 *   entry in one transaction (`withAudit`).
 * The typed e-mail address is never journalled: people type passwords into
 * the wrong field. A known account is named by its id and name.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { isAPIError } from "better-auth/api";
import { parseSetCookieHeader } from "better-auth/cookies";
import type { Database } from "@/db/client";
import { authAccounts, authSessions, authVerifications, users } from "@/db/schema";
import { sendMail } from "../mail";
import {
  auditContextFromRequest,
  recordAuditEvent,
  withAudit,
  type AuditContext,
  type DbExecutor,
} from "../audit";
import type { AuditRole } from "../audit/types";
import { isRole } from "@/lib/permissions";
import {
  LOGIN_RATE_LIMIT,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  RESET_TOKEN_SECONDS,
  SESSION_MAX_SECONDS,
  type RealAuthEnv,
} from "./config";
import type { Auth } from "./instance";
import { hashPassword } from "./password";
import { hitRateLimit, pruneRateLimits } from "./rate-limit";
import { authHeaders } from "./request";

export interface AuthDeps {
  db: Database;
  auth: Auth;
  env: RealAuthEnv;
}

/** A cookie for the server action to set (or clear, with maxAge 0) on its response. */
export interface CookieToSet {
  name: string;
  value: string;
  options: {
    maxAge?: number;
    path?: string;
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: "lax" | "strict" | "none";
  };
}

export type SignInResult =
  | { status: "ok"; userId: string; role: AuditRole; cookies: CookieToSet[] }
  | { status: "invalid" }
  | { status: "rate_limited" };

export interface CurrentSession {
  sessionId: string;
  userId: string;
  name: string;
  email: string;
  role: AuditRole;
  expiresAt: Date;
}

const RESET_PREFIX = "cp-reset:";
const EMAIL_MAX = 254;

/** Lower-cased and trimmed, or null when it cannot be an address (no journal entry needed for those). */
function cleanEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= EMAIL_MAX && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

function requestContext(incoming: Headers): AuditContext {
  return auditContextFromRequest(incoming, { actorType: "user", actorId: null });
}

/** The rate-limit key of an address: IPv4 as is, IPv6 by its /64 (one host usually holds a whole /64). */
export function rateLimitAddress(ip: string | null | undefined): string {
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::")
    ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right]
    : left;
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

async function limited(db: DbExecutor, kind: "login" | "reset", ip: string | null | undefined) {
  const hit = await hitRateLimit(db, `${kind}:${rateLimitAddress(ip)}`, LOGIN_RATE_LIMIT);
  // A new window for this address: a cheap moment to drop keys that have been quiet for a day.
  if (hit.count === 1) await pruneRateLimits(db);
  return hit;
}

async function findAccount(db: DbExecutor, email: string) {
  const [account] = await db
    .select({ id: users.id, name: users.name, role: users.role, status: users.status, locale: users.locale })
    .from(users)
    .where(eq(users.email, email));
  return account ?? null;
}

async function sessionCookieName(auth: Auth): Promise<{ name: string; secure: boolean }> {
  const context = await auth.$context;
  const cookie = context.authCookies.sessionToken;
  return { name: cookie.name, secure: Boolean(cookie.attributes.secure) };
}

/**
 * Cookies Better Auth asked for, as the action sets them. The session cookie
 * lives 30 days (§7 maximum); whether it still works is decided by the session
 * row, whose deadline moves 12 h ahead while the person is active.
 */
async function cookiesFrom(auth: Auth, headers: Headers): Promise<CookieToSet[]> {
  const { name: sessionName } = await sessionCookieName(auth);
  const parsed = parseSetCookieHeader(headers.getSetCookie().join(", "));
  return [...parsed.entries()].map(([name, attrs]) => ({
    name,
    value: attrs.value,
    options: {
      maxAge: name === sessionName ? SESSION_MAX_SECONDS : attrs["max-age"],
      path: attrs.path ?? "/",
      httpOnly: attrs.httponly ?? true,
      secure: attrs.secure ?? false,
      sameSite: (attrs.samesite?.toLowerCase() as CookieToSet["options"]["sameSite"]) ?? "lax",
    },
  }));
}

/** Sign-in with e-mail and password (S-29). Same answer for a wrong address and a wrong password. */
export async function signIn(
  deps: AuthDeps,
  input: { email: unknown; password: unknown },
  incoming: Headers,
): Promise<SignInResult> {
  const { db, auth } = deps;
  const context = requestContext(incoming);
  const hit = await limited(db, "login", context.ip);
  if (!hit.allowed) {
    if (hit.firstRefused)
      await recordAuditEvent(db, context, {
        section: "auth",
        action: "login_failed",
        summaryRu: "Вход остановлен: больше 5 попыток за минуту с одного адреса",
        result: "error",
        errorCode: "RATE_LIMITED",
      });
    return { status: "rate_limited" };
  }

  const email = cleanEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  const account = email ? await findAccount(db, email) : null;
  const refused = async (errorCode: string, why: string) => {
    await recordAuditEvent(db, context, {
      section: "auth",
      action: "login_failed",
      entityType: account ? "user" : null,
      entityId: account?.id ?? null,
      summaryRu: account ? `Неудачный вход: ${account.name} (${why})` : `Неудачный вход: адрес не найден`,
      result: "error",
      errorCode,
    });
    return { status: "invalid" } as const;
  };
  if (!email || !password || password.length > PASSWORD_MAX_LENGTH)
    return refused("INVALID_CREDENTIALS", "неверный пароль");

  let signedIn: { token: string; userId: string; headers: Headers };
  try {
    const { headers, response } = await auth.api.signInEmail({
      body: { email, password, rememberMe: true },
      headers: authHeaders(incoming, context.ip),
      returnHeaders: true,
    });
    signedIn = { token: response.token, userId: response.user.id, headers };
  } catch (error) {
    if (!isAPIError(error)) throw error;
    // The session hook refuses invited and deactivated people after their password matched.
    return error.body?.code === "INVALID_EMAIL_OR_PASSWORD" || error.body?.code === "INVALID_EMAIL"
      ? refused("INVALID_CREDENTIALS", "неверный пароль")
      : refused("ACCOUNT_NOT_ACTIVE", "учётная запись не активна");
  }

  const person = account && account.id === signedIn.userId ? account : await findById(db, signedIn.userId);
  // A sign-in from a browser that already had a session replaces it: the old one ends here.
  const previous = await getCurrentSession(deps, incoming);
  try {
    await withAudit(
      db,
      { ...context, actorId: signedIn.userId, actorRole: person.role },
      async (tx, audit) => {
        await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, signedIn.userId));
        if (previous) await tx.delete(authSessions).where(eq(authSessions.id, previous.sessionId));
        audit.record({
          section: "auth",
          action: "login",
          entityType: "user",
          entityId: signedIn.userId,
          summaryRu: `Вход в панель: ${person.name}`,
        });
      },
    );
  } catch (error) {
    // No usable session without its journal entry (invariant 7): the cookie is not sent.
    await db.delete(authSessions).where(eq(authSessions.token, signedIn.token));
    throw error;
  }
  return {
    status: "ok",
    userId: signedIn.userId,
    role: person.role,
    cookies: await cookiesFrom(auth, signedIn.headers),
  };
}

async function findById(db: DbExecutor, id: string) {
  const [person] = await db
    .select({ name: users.name, role: users.role })
    .from(users)
    .where(eq(users.id, id));
  if (!person) throw new Error(`signIn: user ${id} vanished after sign-in`);
  return person;
}

/**
 * The signed-in person, or null. Refuses (and deletes) a session older than
 * 30 days and the session of anyone who is no longer active (§7).
 */
export async function getCurrentSession(
  { db, auth }: AuthDeps,
  incoming: Headers,
): Promise<CurrentSession | null> {
  if (!incoming.get("cookie")) return null;
  const context = requestContext(incoming);
  let data: Awaited<ReturnType<Auth["api"]["getSession"]>>;
  try {
    data = await auth.api.getSession({ headers: authHeaders(incoming, context.ip) });
  } catch (error) {
    // E.g. the row was deleted between the read and the refresh (sign-out in another tab): signed out.
    console.error("[auth] session lookup failed:", errorLabel(error));
    return null;
  }
  if (!data) return null;
  const { session, user } = data;
  const tooOld = Date.now() - new Date(session.createdAt).getTime() > SESSION_MAX_SECONDS * 1000;
  const status = (user as { status?: string }).status;
  const role = (user as { role?: unknown }).role;
  // A person without a known role is signed out, never given the phone app by default (B-10).
  if (tooOld || status !== "active" || !isRole(role)) {
    await db.delete(authSessions).where(eq(authSessions.id, session.id));
    return null;
  }
  return {
    sessionId: session.id,
    userId: user.id,
    name: user.name,
    email: user.email,
    role,
    expiresAt: new Date(session.expiresAt),
  };
}

/** Ends this device's session and clears its cookie. Signed out already: only the cookie is cleared. */
export async function signOut(deps: AuthDeps, incoming: Headers): Promise<{ cookies: CookieToSet[] }> {
  const { db, auth } = deps;
  const current = await getCurrentSession(deps, incoming);
  if (current) {
    const context = { ...requestContext(incoming), actorId: current.userId, actorRole: current.role };
    await withAudit(db, context, async (tx, audit) => {
      await tx.delete(authSessions).where(eq(authSessions.id, current.sessionId));
      audit.record({
        section: "auth",
        action: "logout",
        entityType: "user",
        entityId: current.userId,
        summaryRu: `Выход из панели: ${current.name}`,
      });
    });
  }
  return { cookies: await clearSessionCookie(auth) };
}

/** The cookie that removes this device's session cookie. */
export async function clearSessionCookie(auth: Auth): Promise<CookieToSet[]> {
  const { name, secure } = await sessionCookieName(auth);
  return [{ name, value: "", options: { maxAge: 0, path: "/", httpOnly: true, secure, sameSite: "lax" } }];
}

/**
 * What may be logged of an error: its class and the PostgreSQL code, never
 * its message (a database error's message carries the query's parameters).
 */
export function errorLabel(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const cause = error.cause as { code?: unknown } | undefined;
  const code = (error as { code?: unknown }).code ?? cause?.code;
  return typeof code === "string" ? `${error.name} (${code})` : error.name;
}

const resetIdentifier = (token: string) => RESET_PREFIX + createHash("sha256").update(token).digest("hex");

function resetMail(locale: string, name: string, url: string) {
  return locale === "pt-BR"
    ? {
        subject: "Casa Prumo: nova senha do painel",
        text: `Olá, ${name}.\n\nPara criar uma nova senha do painel Casa Prumo, abra este link (vale por 1 hora, uma vez):\n${url}\n\nDepois da troca, todos os dispositivos saem do painel. Se não foi você, ignore este e-mail.`,
      }
    : {
        subject: "Casa Prumo: новый пароль для панели",
        text: `${name}, здравствуйте.\n\nЧтобы задать новый пароль для панели Casa Prumo, откройте ссылку (действует 1 час, один раз):\n${url}\n\nПосле смены пароля все устройства выйдут из панели. Если вы не запрашивали смену, просто удалите это письмо.`,
      };
}

/**
 * Password-reset request (S-29). The answer is the same whether or not the
 * address has an account; a link goes only to an active one. A new link
 * replaces the person's earlier ones.
 */
export async function requestPasswordReset(
  { db, env }: AuthDeps,
  input: { email: unknown },
  incoming: Headers,
): Promise<{ status: "sent" | "rate_limited" }> {
  const context = requestContext(incoming);
  if (!(await limited(db, "reset", context.ip)).allowed) return { status: "rate_limited" };
  const email = cleanEmail(input.email);
  const account = email ? await findAccount(db, email) : null;
  if (!email || !account || account.status !== "active") return { status: "sent" };

  const token = randomBytes(32).toString("base64url");
  await withAudit(db, context, async (tx, audit) => {
    await tx
      .delete(authVerifications)
      .where(
        and(eq(authVerifications.value, account.id), like(authVerifications.identifier, `${RESET_PREFIX}%`)),
      );
    await tx.insert(authVerifications).values({
      identifier: resetIdentifier(token),
      value: account.id,
      expiresAt: sql`now() + make_interval(secs => ${RESET_TOKEN_SECONDS})`,
    });
    audit.record({
      section: "auth",
      action: "password_reset_requested",
      entityType: "user",
      entityId: account.id,
      summaryRu: `Запрошена ссылка для нового пароля: ${account.name}`,
    });
  });
  const url = `${env.baseUrl}/reset/new#token=${token}`;
  const mail = resetMail(account.locale, account.name, url);
  try {
    await sendMail({ to: email, subject: mail.subject, text: mail.text, kind: "password_reset" });
  } catch (error) {
    // The link is saved; the person can ask again. The answer stays the same either way.
    console.error("Password-reset e-mail was not sent:", error instanceof Error ? error.message : error);
  }
  return { status: "sent" };
}

export type ResetPasswordResult = { status: "ok" | "invalid_token" | "weak_password" | "rate_limited" };

class InvalidResetToken extends Error {}

/** Sets the password of a hash already computed; the credential account is made if missing. */
export async function storePassword(tx: DbExecutor, userId: string, passwordHash: string): Promise<void> {
  await tx
    .insert(authAccounts)
    .values({ accountId: userId, providerId: "credential", userId, password: passwordHash })
    .onConflictDoUpdate({
      target: [authAccounts.providerId, authAccounts.accountId],
      set: { password: passwordHash, updatedAt: new Date() },
    });
}

export function passwordProblem(password: unknown): "weak_password" | null {
  return typeof password === "string" &&
    [...password].length >= PASSWORD_MIN_LENGTH &&
    password.length <= PASSWORD_MAX_LENGTH
    ? null
    : "weak_password";
}

/**
 * New password from a reset link: one transaction uses up the link, stores
 * the argon2id hash, signs the person out on every device and journals it.
 */
export async function resetPassword(
  { db }: AuthDeps,
  input: { token: unknown; password: unknown },
  incoming: Headers,
): Promise<ResetPasswordResult> {
  const context = requestContext(incoming);
  if (!(await limited(db, "reset", context.ip)).allowed) return { status: "rate_limited" };
  if (typeof input.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(input.token))
    return { status: "invalid_token" };
  const problem = passwordProblem(input.password);
  if (problem) return { status: problem };
  const passwordHash = await hashPassword(input.password as string);
  const identifier = resetIdentifier(input.token);

  try {
    await withAudit(db, context, async (tx, audit) => {
      const [used] = await tx
        .delete(authVerifications)
        .where(and(eq(authVerifications.identifier, identifier), sql`${authVerifications.expiresAt} > now()`))
        .returning({ userId: authVerifications.value });
      if (!used) throw new InvalidResetToken();
      const [person] = await tx
        .select({ id: users.id, name: users.name, status: users.status })
        .from(users)
        .where(eq(users.id, used.userId));
      if (!person || person.status !== "active") throw new InvalidResetToken();
      // Any other link of this person (two requests at once) ends with this one.
      await tx
        .delete(authVerifications)
        .where(
          and(eq(authVerifications.value, person.id), like(authVerifications.identifier, `${RESET_PREFIX}%`)),
        );
      await storePassword(tx, person.id, passwordHash);
      await tx.update(users).set({ emailVerified: true }).where(eq(users.id, person.id));
      const ended = await tx
        .delete(authSessions)
        .where(eq(authSessions.userId, person.id))
        .returning({ id: authSessions.id });
      audit.record({
        section: "auth",
        action: "password_reset",
        entityType: "user",
        entityId: person.id,
        summaryRu: `Новый пароль по ссылке из письма: ${person.name}; завершено сеансов: ${ended.length}`,
      });
    });
  } catch (error) {
    if (error instanceof InvalidResetToken) return { status: "invalid_token" };
    throw error;
  }
  return { status: "ok" };
}
