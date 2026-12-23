/**
 * A person's own sign-in safety (B-09b, docs/BACKEND.md §7 "device list with
 * remote sign-out"): the devices signed in to their account, ending one or
 * all the others, and a new password that ends every other session.
 *
 * Every function starts from the signed-in session of this browser
 * (`getCurrentSession`) and touches only that person's rows. Journal:
 * `session_ended` (one device or all others), `password_changed`,
 * `password_change_failed` (wrong current password or authenticator code; the
 * typed passwords and codes are never journalled or logged).
 */
import { and, desc, eq, isNotNull, like, ne, sql } from "drizzle-orm";
import { authAccounts, authSessions, authVerifications } from "@/db/schema";
import { recordAuditEvent, withAudit } from "../audit";
import { PASSWORD_MAX_LENGTH, SESSION_MAX_SECONDS } from "./config";
import { deviceLabel } from "./devices";
import { hashPassword, verifyPassword } from "./password";
import { matchOwnCode, useUpOwnCode } from "./two-factor";
import {
  accountFailures,
  getCurrentSession,
  passwordProblem,
  RESET_PREFIX,
  requestContext,
  storePassword,
  type AuthDeps,
  type CurrentSession,
} from "./service";

/** One signed-in device as its owner sees it. */
export interface SessionView {
  id: string;
  /** "Chrome · Windows", or "" when the browser was not recognised. */
  label: string;
  ip: string | null;
  signedInAt: Date;
  /** Approximate: the session row moves at most every 5 minutes of use. */
  lastActiveAt: Date;
  current: boolean;
}

/**
 * A signed-in device: the code step done (half-open sessions are not devices
 * yet), within its sliding deadline and the 30-day cap. Also used for the
 * owner's list of staff devices (B-12b).
 */
export function liveSession() {
  return and(
    isNotNull(authSessions.twoFactorAt),
    sql`${authSessions.expiresAt} > now()`,
    sql`${authSessions.createdAt} > now() - make_interval(secs => ${SESSION_MAX_SECONDS})`,
  )!;
}

/** Password tries in Settings use their own key, so they never lock the sign-in screen. */
const passwordKey = (userId: string) => `password-user:${userId}`;

function actor(current: CurrentSession, incoming: Headers) {
  return { ...requestContext(incoming), actorId: current.userId, actorRole: current.role };
}

/**
 * The person's signed-in devices, this one first, then by last use. Half-open
 * sessions (password typed, code still owed) are not devices yet and are not
 * listed; sessions past the 30-day cap are not either. Null when signed out.
 */
export async function listOwnSessions(deps: AuthDeps, incoming: Headers): Promise<SessionView[] | null> {
  const current = await getCurrentSession(deps, incoming);
  if (!current) return null;
  const rows = await deps.db
    .select({
      id: authSessions.id,
      userAgent: authSessions.userAgent,
      ip: authSessions.ipAddress,
      signedInAt: authSessions.twoFactorAt,
      lastActiveAt: authSessions.updatedAt,
    })
    .from(authSessions)
    .where(and(eq(authSessions.userId, current.userId), liveSession()))
    .orderBy(desc(authSessions.updatedAt));
  return rows
    .map((row) => ({
      id: row.id,
      label: deviceLabel(row.userAgent),
      ip: row.ip,
      signedInAt: row.signedInAt!,
      lastActiveAt: row.lastActiveAt,
      current: row.id === current.sessionId,
    }))
    .sort((a, b) => Number(b.current) - Number(a.current));
}

class NoSuchSession extends Error {}

export type EndSessionResult = { status: "ok"; ended: number } | { status: "signed_out" | "not_found" };

/**
 * Signs one of the person's other devices out (its next request opens the
 * login screen). This browser signs out with «Выйти», not from here.
 */
export async function endOwnSession(
  deps: AuthDeps,
  incoming: Headers,
  sessionId: unknown,
): Promise<EndSessionResult> {
  const current = await getCurrentSession(deps, incoming);
  if (!current) return { status: "signed_out" };
  if (typeof sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(sessionId) || sessionId === current.sessionId)
    return { status: "not_found" };
  try {
    return await withAudit(deps.db, actor(current, incoming), async (tx, audit) => {
      const [ended] = await tx
        .delete(authSessions)
        .where(and(eq(authSessions.id, sessionId), eq(authSessions.userId, current.userId)))
        .returning({ userAgent: authSessions.userAgent });
      // Not this person's, or gone already: nothing to journal, nothing committed.
      if (!ended) throw new NoSuchSession();
      audit.record({
        section: "auth",
        action: "session_ended",
        entityType: "user",
        entityId: current.userId,
        summaryRu: `Выход на другом устройстве: ${current.name}; ${deviceLabel(ended.userAgent) || "браузер не распознан"}`,
      });
      return { status: "ok", ended: 1 } as const;
    });
  } catch (error) {
    if (error instanceof NoSuchSession) return { status: "not_found" };
    throw error;
  }
}

/** Signs every other device of the person out, half-open ones included; this browser stays. */
export async function endOtherSessions(deps: AuthDeps, incoming: Headers): Promise<EndSessionResult> {
  const current = await getCurrentSession(deps, incoming);
  if (!current) return { status: "signed_out" };
  return withAudit(deps.db, actor(current, incoming), async (tx, audit) => {
    const ended = await tx
      .delete(authSessions)
      .where(and(eq(authSessions.userId, current.userId), ne(authSessions.id, current.sessionId)))
      .returning({ id: authSessions.id });
    audit.record({
      section: "auth",
      action: "session_ended",
      entityType: "user",
      entityId: current.userId,
      summaryRu: `Выход на всех других устройствах: ${current.name}; завершено сеансов: ${ended.length}`,
    });
    return { status: "ok", ended: ended.length } as const;
  });
}

export type ChangePasswordResult =
  | { status: "ok"; ended: number }
  | {
      status:
        "signed_out" | "wrong_password" | "wrong_code" | "weak_password" | "same_password" | "rate_limited";
    };

/**
 * New password from Settings: full re-authentication first (OWASP ASVS 5.0
 * V7.5.1), the current password and a code from the authenticator app (or an
 * unused backup code), so an open browser alone, or a password seen over a
 * shoulder, cannot take the account. Then one transaction uses up the code,
 * stores the new argon2id hash, ends every other session of the person
 * (half-open ones too) and any reset link, and journals it. This browser
 * stays signed in. A sign-in that checked the old password meanwhile is
 * refused by the password stamp (service.ts).
 *
 * 10 wrong current passwords in 15 minutes stop tries for the window, keyed
 * by the person (the sign-in screen keeps its own count). Wrong codes count
 * towards the same 10-in-15-minutes budget as codes on the sign-in screen,
 * so this form gives no extra guesses.
 */
export async function changeOwnPassword(
  deps: AuthDeps,
  incoming: Headers,
  input: { current: unknown; next: unknown; code: unknown },
): Promise<ChangePasswordResult> {
  const { db } = deps;
  const current = await getCurrentSession(deps, incoming);
  if (!current) return { status: "signed_out" };
  const context = actor(current, incoming);

  const key = passwordKey(current.userId);
  const codeKey = accountFailures.key("2fa", current.userId);
  for (const [limitKey, what] of [
    [key, "неверных паролей"],
    [codeKey, "неверных кодов 2FA"],
  ] as const) {
    const limit = await accountFailures.over(db, limitKey);
    if (!limit.over) continue;
    if (limit.firstRefused)
      await recordAuditEvent(db, context, {
        section: "auth",
        action: "password_change_failed",
        entityType: "user",
        entityId: current.userId,
        summaryRu: `Смена пароля остановлена: ${current.name}, больше 10 ${what} за 15 минут`,
        result: "error",
        errorCode: "ACCOUNT_RATE_LIMITED",
      });
    return { status: "rate_limited" };
  }

  const typed = typeof input.current === "string" ? input.current : "";
  const [account] = await db
    .select({ password: authAccounts.password, updatedAt: authAccounts.updatedAt })
    .from(authAccounts)
    .where(and(eq(authAccounts.userId, current.userId), eq(authAccounts.providerId, "credential")));
  const right =
    typed.length > 0 &&
    typed.length <= PASSWORD_MAX_LENGTH &&
    !!account?.password &&
    (await verifyPassword({ hash: account.password, password: typed }));
  if (!right) {
    await accountFailures.failed(db, key);
    await recordAuditEvent(db, context, {
      section: "auth",
      action: "password_change_failed",
      entityType: "user",
      entityId: current.userId,
      summaryRu: `Смена пароля не выполнена: ${current.name} (неверный текущий пароль)`,
      result: "error",
      errorCode: "INVALID_CREDENTIALS",
    });
    return { status: "wrong_password" };
  }
  if (passwordProblem(input.next)) return { status: "weak_password" };
  if (input.next === typed) return { status: "same_password" };
  const code = await matchOwnCode(deps, current.userId, input.code);
  if (!code) {
    await accountFailures.failed(db, codeKey);
    await recordAuditEvent(db, context, {
      section: "auth",
      action: "password_change_failed",
      entityType: "user",
      entityId: current.userId,
      summaryRu: `Смена пароля не выполнена: ${current.name} (неверный код 2FA)`,
      result: "error",
      errorCode: "TWO_FACTOR_INVALID",
    });
    return { status: "wrong_code" };
  }
  const passwordHash = await hashPassword(input.next as string);

  return withAudit(db, context, async (tx, audit) => {
    // Changed meanwhile (a reset link, another tab): the current password checked above is stale.
    const [now] = await tx
      .select({ updatedAt: authAccounts.updatedAt })
      .from(authAccounts)
      .where(and(eq(authAccounts.userId, current.userId), eq(authAccounts.providerId, "credential")))
      .for("update");
    if (!now || now.updatedAt.getTime() !== account!.updatedAt.getTime())
      return { status: "wrong_password" } as const;
    // The code works once: a second tab, or the sign-in screen, with the same code is refused.
    const used = await useUpOwnCode(tx, current.userId, code);
    if (!used) return { status: "wrong_code" } as const;
    await storePassword(tx, current.userId, passwordHash);
    await tx
      .delete(authVerifications)
      .where(
        and(
          eq(authVerifications.value, current.userId),
          like(authVerifications.identifier, `${RESET_PREFIX}%`),
        ),
      );
    const ended = await tx
      .delete(authSessions)
      .where(and(eq(authSessions.userId, current.userId), ne(authSessions.id, current.sessionId)))
      .returning({ id: authSessions.id });
    audit.record({
      section: "auth",
      action: "password_changed",
      entityType: "user",
      entityId: current.userId,
      summaryRu:
        `Пароль изменён в настройках: ${current.name}; завершено сеансов на других устройствах: ${ended.length}` +
        (used.backupCodesLeft === null
          ? ""
          : `; подтверждено резервным кодом, осталось кодов: ${used.backupCodesLeft}`),
    });
    return { status: "ok", ended: ended.length } as const;
  });
}

/** The same as `useUpOwnCode`; named so React's hook rule does not mistake it for a hook. */
const spendOwnCode = useUpOwnCode;

export type ConfirmIdentityResult =
  | {
      status: "ok";
      current: CurrentSession;
      /** Use it up inside the transaction that does the confirmed step; false when used meanwhile. */
      useUp: (tx: Parameters<typeof useUpOwnCode>[0]) => Promise<boolean>;
    }
  | { status: "signed_out" | "wrong_password" | "wrong_code" | "rate_limited" };

/**
 * Re-authentication before a dangerous step (B-43b: installing an update, going
 * back to an earlier version, restarting the server; BACKEND §18.2): the
 * person's password and a code from their authenticator app (or an unused
 * backup code), as for a new password. Wrong tries count towards the same
 * 10-in-15-minutes limits as the password form and the sign-in codes, and are
 * journalled with `what` (never the typed values). The code is only matched
 * here; the caller uses it up in its own transaction, so it works once.
 */
export async function confirmIdentity(
  deps: AuthDeps,
  incoming: Headers,
  input: { password: unknown; code: unknown },
  what: string,
): Promise<ConfirmIdentityResult> {
  const { db } = deps;
  const current = await getCurrentSession(deps, incoming);
  if (!current) return { status: "signed_out" };
  const context = actor(current, incoming);
  const key = passwordKey(current.userId);
  const codeKey = accountFailures.key("2fa", current.userId);
  const failed = (errorCode: string, why: string) =>
    recordAuditEvent(db, context, {
      section: "auth",
      action: "step_up_failed",
      entityType: "user",
      entityId: current.userId,
      summaryRu: `Подтверждение не пройдено (${what}): ${current.name}, ${why}`,
      result: "error",
      errorCode,
    });
  for (const [limitKey, why] of [
    [key, "больше 10 неверных паролей за 15 минут"],
    [codeKey, "больше 10 неверных кодов 2FA за 15 минут"],
  ] as const) {
    const limit = await accountFailures.over(db, limitKey);
    if (!limit.over) continue;
    if (limit.firstRefused) await failed("ACCOUNT_RATE_LIMITED", why);
    return { status: "rate_limited" };
  }
  const typed = typeof input.password === "string" ? input.password : "";
  const [account] = await db
    .select({ password: authAccounts.password })
    .from(authAccounts)
    .where(and(eq(authAccounts.userId, current.userId), eq(authAccounts.providerId, "credential")));
  const right =
    typed.length > 0 &&
    typed.length <= PASSWORD_MAX_LENGTH &&
    !!account?.password &&
    (await verifyPassword({ hash: account.password, password: typed }));
  if (!right) {
    await accountFailures.failed(db, key);
    await failed("INVALID_CREDENTIALS", "неверный пароль");
    return { status: "wrong_password" };
  }
  const code = await matchOwnCode(deps, current.userId, input.code);
  if (!code) {
    await accountFailures.failed(db, codeKey);
    await failed("TWO_FACTOR_INVALID", "неверный код 2FA");
    return { status: "wrong_code" };
  }
  return {
    status: "ok",
    current,
    useUp: async (tx) => (await spendOwnCode(tx, current.userId, code)) !== null,
  };
}
