/**
 * Second sign-in step for every role (B-09, docs/BACKEND.md §7,
 * docs/adr/0012-two-factor.md): a code from an authenticator app such as
 * Google Authenticator, or a one-time backup code.
 *
 * After the password (`signIn`) the browser holds a half-open session
 * (`auth_sessions.two_factor_at` null). It opens nothing but `/login/2fa`,
 * lasts 10 minutes and takes 5 wrong codes; then the person starts again with
 * the password. A person without a confirmed authenticator enrols on that
 * screen first (first sign-in, or after the owner reset their 2FA): a new
 * secret per half-open session, confirmed by its first code, then ten backup
 * codes shown once.
 *
 * Journal: `login` with `last_login_at` in the transaction that completes the
 * session; `two_factor_enabled` at enrolment; `login_failed` for each wrong
 * code (never the code itself) and for the first refusal of a full window;
 * `two_factor_reset` when the owner (or the server console) clears a
 * person's 2FA. Secrets and codes are never logged or journalled.
 */
import { createHmac } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { authBackupCodes, authSessions, authTwoFactor, users } from "@/db/schema";
import { decryptSecret, encryptSecret } from "../secrets";
import {
  recordAuditEvent,
  withAudit,
  type AuditContext,
  type AuditRecorder,
  type DbExecutor,
} from "../audit";
import type { AuditRole } from "../audit/types";
import { isRole } from "@/lib/permissions";
import { SECOND_FACTOR_ATTEMPTS, SECOND_FACTOR_SECONDS } from "./config";
import { isNewDevice, recordDevice } from "./devices";
import {
  accountFailures,
  requestContext,
  sessionCookieName,
  sessionFromCookie,
  type AuthDeps,
  type CookieToSet,
} from "./service";
import {
  backupCodeHash,
  base32Decode,
  generateBackupCodes,
  generateTotpSecret,
  matchTotp,
  normalizeBackupCode,
  otpauthUri,
} from "./totp";

export type SecondFactorStage = "verify" | "enrol";

/** A half-open session: the password was right, the code is owed. */
export interface PendingSession {
  sessionId: string;
  userId: string;
  name: string;
  email: string;
  role: AuditRole;
  failures: number;
  stage: SecondFactorStage;
}

const secretPurpose = (userId: string) => `auth_two_factor.secret:${userId}`;

/** The key of the backup-code hashes, derived from the master key (never the master key itself). */
function backupKey(masterKey: Buffer): Buffer {
  return createHmac("sha256", masterKey).update("cp-backup-code-key-v1").digest();
}

async function confirmedTwoFactor(db: DbExecutor, userId: string) {
  const [row] = await db.select().from(authTwoFactor).where(eq(authTwoFactor.userId, userId));
  return row ?? null;
}

/**
 * This browser's half-open session, or null: none, already complete, older
 * than 10 minutes, or of a person who is no longer active (the last two are
 * deleted). The stage says whether the person enters a code or enrols first.
 */
export async function getPendingSession(deps: AuthDeps, incoming: Headers): Promise<PendingSession | null> {
  const data = await sessionFromCookie(deps, incoming);
  if (!data) return null;
  const session = data.session as typeof data.session & {
    twoFactorAt?: unknown;
    twoFactorFailures?: unknown;
  };
  if (session.twoFactorAt) return null;
  const user = data.user as typeof data.user & { status?: string; role?: unknown };
  const expired = Date.now() - new Date(session.createdAt).getTime() > SECOND_FACTOR_SECONDS * 1000;
  if (expired || user.status !== "active" || !isRole(user.role)) {
    await deps.db.delete(authSessions).where(eq(authSessions.id, session.id));
    return null;
  }
  const row = await confirmedTwoFactor(deps.db, user.id);
  return {
    sessionId: session.id,
    userId: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    failures: Number(session.twoFactorFailures ?? 0),
    stage: row?.confirmedAt ? "verify" : "enrol",
  };
}

/** Whether this browser is signed in, owes a code (and which kind of screen), or neither. */
export type SecondFactorState =
  | { status: "verify"; newDevice: boolean }
  | { status: "enrol"; secret: string; uri: string; account: string; newDevice: boolean }
  | { status: "none" };

/**
 * What the code screen shows. For a person without an authenticator it
 * starts (or, on a reload, continues) the enrolment of this half-open
 * session: the secret is made here, stored encrypted and shown to this
 * browser only. A secret started by another session is replaced, so a
 * secret someone else saw can never be confirmed.
 */
export async function secondFactorState(deps: AuthDeps, incoming: Headers): Promise<SecondFactorState> {
  const pending = await getPendingSession(deps, incoming);
  if (!pending) return { status: "none" };
  const { db, env, auth } = deps;
  // B-09b: the «Новое устройство» notice before the code.
  const newDevice = await isNewDevice(db, pending.userId, incoming, (await sessionCookieName(auth)).secure);
  if (pending.stage === "verify") return { status: "verify", newDevice };
  const row = await confirmedTwoFactor(db, pending.userId);
  let secret: string | null = null;
  if (row && !row.confirmedAt && row.enrolSessionId === pending.sessionId) {
    try {
      secret = decryptSecret(row.secret, secretPurpose(pending.userId), env.masterKey);
    } catch {
      secret = null; // Another master key since: start over with a new secret.
    }
  }
  if (!secret) {
    secret = generateTotpSecret();
    const stored = encryptSecret(secret, secretPurpose(pending.userId), env.masterKey);
    const [saved] = await db
      .insert(authTwoFactor)
      .values({ userId: pending.userId, secret: stored, enrolSessionId: pending.sessionId })
      .onConflictDoUpdate({
        target: authTwoFactor.userId,
        set: { secret: stored, enrolSessionId: pending.sessionId, lastStep: null, updatedAt: new Date() },
        // A confirmed authenticator is never replaced from here (only by a reset).
        setWhere: isNull(authTwoFactor.confirmedAt),
      })
      .returning({ userId: authTwoFactor.userId });
    if (!saved) return { status: "verify", newDevice };
  }
  return {
    status: "enrol",
    secret,
    uri: otpauthUri(secret, pending.email),
    account: pending.email,
    newDevice,
  };
}

/** A completed sign-in from a browser the person had not used (B-09b): what the owner is told. */
export interface NewDeviceSignIn {
  userId: string;
  name: string;
  role: AuditRole;
  /** "Chrome · Windows", or "" when the browser was not recognised. */
  label: string;
  ip: string | null;
  at: Date;
}

export type SecondFactorResult =
  | {
      status: "ok";
      userId: string;
      role: AuditRole;
      backupCodes: string[] | null;
      /** The device cookie (B-09b) for the action to set with the response. */
      cookies: CookieToSet[];
      newDevice: NewDeviceSignIn | null;
    }
  | { status: "invalid"; attemptsLeft: number }
  | { status: "expired" | "too_many" | "rate_limited" };

class SessionGone extends Error {}
class CodeRaced extends Error {}

/**
 * The second step: the code from the app (6 digits) or, once the app is set
 * up, a backup code. Completes the half-open session in one journalled
 * transaction. At enrolment the first right code confirms the secret and the
 * answer carries the ten new backup codes, shown once.
 */
export async function submitSecondFactor(
  deps: AuthDeps,
  input: { code: unknown },
  incoming: Headers,
): Promise<SecondFactorResult> {
  const { db, env } = deps;
  const pending = await getPendingSession(deps, incoming);
  if (!pending) return { status: "expired" };
  const context: AuditContext = {
    ...requestContext(incoming),
    actorId: pending.userId,
    actorRole: pending.role,
  };

  const accountKey = accountFailures.key("2fa", pending.userId);
  const limit = await accountFailures.over(db, accountKey);
  if (limit.over) {
    if (limit.firstRefused)
      await recordAuditEvent(db, context, {
        section: "auth",
        action: "login_failed",
        entityType: "user",
        entityId: pending.userId,
        summaryRu: `Вход остановлен: ${pending.name}, больше 10 неверных кодов 2FA за 15 минут`,
        result: "error",
        errorCode: "ACCOUNT_RATE_LIMITED",
      });
    return { status: "rate_limited" };
  }

  const typed = typeof input.code === "string" ? input.code.trim() : "";
  const row = await confirmedTwoFactor(db, pending.userId);
  let totpStep: number | null = null;
  let backupCodeId: string | null = null;
  const enrolling = pending.stage === "enrol";
  if (row && (enrolling ? !row.confirmedAt && row.enrolSessionId === pending.sessionId : row.confirmedAt))
    ({ totpStep, backupCodeId } = await matchCode(deps, pending.userId, row, typed, !enrolling));

  if (totpStep === null && backupCodeId === null) return wrongCode(deps, pending, context, accountKey);

  const backupCodes = enrolling ? generateBackupCodes() : null;
  const { secure } = await sessionCookieName(deps.auth);
  let device: Awaited<ReturnType<typeof recordDevice>> | null = null;
  try {
    await withAudit(db, context, async (tx, audit) => {
      const [completed] = await tx
        .update(authSessions)
        .set({ twoFactorAt: new Date() })
        .where(and(eq(authSessions.id, pending.sessionId), isNull(authSessions.twoFactorAt)))
        .returning({ id: authSessions.id });
      // Ended meanwhile: a password reset, a 2FA reset or a sign-out in another tab.
      if (!completed) throw new SessionGone();

      let remaining: number | null = null;
      if (enrolling) {
        const [confirmed] = await tx
          .update(authTwoFactor)
          .set({ confirmedAt: new Date(), enrolSessionId: null, lastStep: totpStep })
          .where(
            and(
              eq(authTwoFactor.userId, pending.userId),
              isNull(authTwoFactor.confirmedAt),
              eq(authTwoFactor.enrolSessionId, pending.sessionId),
            ),
          )
          .returning({ userId: authTwoFactor.userId });
        if (!confirmed) throw new CodeRaced();
        const key = backupKey(env.masterKey);
        await tx.delete(authBackupCodes).where(eq(authBackupCodes.userId, pending.userId));
        await tx.insert(authBackupCodes).values(
          backupCodes!.map((code) => ({
            userId: pending.userId,
            codeHash: backupCodeHash(normalizeBackupCode(code)!, key),
          })),
        );
        await tx.update(users).set({ totpEnabled: true }).where(eq(users.id, pending.userId));
        audit.record({
          section: "auth",
          action: "two_factor_enabled",
          entityType: "user",
          entityId: pending.userId,
          summaryRu: `Подключён Google Authenticator: ${pending.name}; выданы 10 резервных кодов`,
        });
      } else {
        const used = await useUpCode(tx, pending.userId, { totpStep, backupCodeId });
        if (!used) throw new CodeRaced();
        remaining = used.backupCodesLeft;
      }

      await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, pending.userId));
      device = await recordDevice(tx, pending.userId, incoming, context.userAgent, secure);
      if (device.isNew)
        audit.record({
          section: "auth",
          action: "new_device",
          entityType: "user",
          entityId: pending.userId,
          summaryRu: `Вход с нового устройства: ${pending.name}; ${device.label || "браузер не распознан"}`,
        });
      audit.record({
        section: "auth",
        action: "login",
        entityType: "user",
        entityId: pending.userId,
        summaryRu:
          remaining === null
            ? `Вход в панель: ${pending.name}`
            : `Вход в панель по резервному коду: ${pending.name}; осталось кодов: ${remaining}`,
      });
    });
  } catch (error) {
    if (error instanceof SessionGone) return { status: "expired" };
    if (error instanceof CodeRaced) return wrongCode(deps, pending, context, accountKey);
    throw error;
  }
  const seen = device as Awaited<ReturnType<typeof recordDevice>> | null;
  return {
    status: "ok",
    userId: pending.userId,
    role: pending.role,
    backupCodes,
    cookies: seen?.cookies ?? [],
    newDevice: seen?.isNew
      ? {
          userId: pending.userId,
          name: pending.name,
          role: pending.role,
          label: seen.label,
          ip: context.ip ?? null,
          at: new Date(),
        }
      : null,
  };
}

/** A typed code that matched: the authenticator's time step, or the id of an unused backup code. */
export interface CodeMatch {
  totpStep: number | null;
  backupCodeId: string | null;
}

/**
 * Checks a typed code against the person's authenticator row (read only):
 * 6 digits against the secret (only steps after the last one used), or, when
 * `allowBackup`, an unused backup code. Neither field set: wrong code.
 */
async function matchCode(
  { db, env }: Pick<AuthDeps, "db" | "env">,
  userId: string,
  row: { secret: string; lastStep: number | null },
  typed: string,
  allowBackup: boolean,
): Promise<CodeMatch> {
  const digits = typed.replace(/\s/g, "");
  if (/^\d{6}$/.test(digits)) {
    let secret: Buffer | null = null;
    try {
      secret = base32Decode(decryptSecret(row.secret, secretPurpose(userId), env.masterKey));
    } catch (error) {
      // The master key changed or the value is damaged: nobody can pass until the owner resets 2FA.
      console.error("[auth] authenticator secret unreadable:", error instanceof Error ? error.name : "error");
    }
    return {
      totpStep: secret ? matchTotp(secret, digits, { afterStep: row.lastStep }) : null,
      backupCodeId: null,
    };
  }
  if (!allowBackup) return { totpStep: null, backupCodeId: null };
  const normalized = normalizeBackupCode(typed);
  if (!normalized) return { totpStep: null, backupCodeId: null };
  const [code] = await db
    .select({ id: authBackupCodes.id })
    .from(authBackupCodes)
    .where(
      and(
        eq(authBackupCodes.userId, userId),
        eq(authBackupCodes.codeHash, backupCodeHash(normalized, backupKey(env.masterKey))),
        isNull(authBackupCodes.usedAt),
      ),
    );
  return { totpStep: null, backupCodeId: code?.id ?? null };
}

/**
 * Uses up a matched code in the caller's transaction: the authenticator's
 * step only moves forward (two tabs with the same code cannot both pass), a
 * backup code works once. Null when another request used it first.
 */
async function useUpCode(
  tx: DbExecutor,
  userId: string,
  match: CodeMatch,
): Promise<{ backupCodesLeft: number | null } | null> {
  if (match.totpStep !== null) {
    const [moved] = await tx
      .update(authTwoFactor)
      .set({ lastStep: match.totpStep })
      .where(
        and(
          eq(authTwoFactor.userId, userId),
          sql`(${authTwoFactor.lastStep} is null or ${authTwoFactor.lastStep} < ${match.totpStep})`,
        ),
      )
      .returning({ userId: authTwoFactor.userId });
    return moved ? { backupCodesLeft: null } : null;
  }
  if (match.backupCodeId === null) return null;
  const [used] = await tx
    .update(authBackupCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(authBackupCodes.id, match.backupCodeId), isNull(authBackupCodes.usedAt)))
    .returning({ id: authBackupCodes.id });
  if (!used) return null;
  const [left] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(authBackupCodes)
    .where(and(eq(authBackupCodes.userId, userId), isNull(authBackupCodes.usedAt)));
  return { backupCodesLeft: left?.count ?? 0 };
}

/**
 * Step-up check for a signed-in person (B-09b, password change): their
 * authenticator code or an unused backup code. Read only; null when wrong or
 * when the person has no confirmed authenticator.
 */
export async function matchOwnCode(
  deps: Pick<AuthDeps, "db" | "env">,
  userId: string,
  typed: unknown,
): Promise<CodeMatch | null> {
  if (typeof typed !== "string" || typed.length > 64) return null;
  const row = await confirmedTwoFactor(deps.db, userId);
  if (!row?.confirmedAt) return null;
  const match = await matchCode(deps, userId, row, typed.trim(), true);
  return match.totpStep === null && match.backupCodeId === null ? null : match;
}

/** Uses up a code `matchOwnCode` accepted, inside the caller's transaction; null when it was used meanwhile. */
export const useUpOwnCode = useUpCode;

/** A wrong code: journalled, counted for the account and the session; the fifth ends the session. */
async function wrongCode(
  { db }: AuthDeps,
  pending: PendingSession,
  context: AuditContext,
  accountKey: string,
): Promise<SecondFactorResult> {
  await accountFailures.failed(db, accountKey);
  const [counted] = await db
    .update(authSessions)
    .set({ twoFactorFailures: sql`${authSessions.twoFactorFailures} + 1` })
    .where(eq(authSessions.id, pending.sessionId))
    .returning({ failures: authSessions.twoFactorFailures });
  const failures = counted?.failures ?? SECOND_FACTOR_ATTEMPTS;
  const ended = failures >= SECOND_FACTOR_ATTEMPTS;
  if (ended) await db.delete(authSessions).where(eq(authSessions.id, pending.sessionId));
  await recordAuditEvent(db, context, {
    section: "auth",
    action: "login_failed",
    entityType: "user",
    entityId: pending.userId,
    summaryRu: ended
      ? `Неудачный вход: ${pending.name} (${SECOND_FACTOR_ATTEMPTS} неверных кодов 2FA, нужен пароль заново)`
      : `Неудачный вход: ${pending.name} (неверный код 2FA)`,
    result: "error",
    errorCode: ended ? "TWO_FACTOR_TOO_MANY" : "TWO_FACTOR_INVALID",
  });
  return ended
    ? { status: "too_many" }
    : { status: "invalid", attemptsLeft: SECOND_FACTOR_ATTEMPTS - failures };
}

export type ResetTwoFactorResult =
  { status: "ok"; name: string; endedSessions: number } | { status: "not_found" };

/**
 * Clears a person's authenticator and backup codes and signs them out on
 * every device (B-09): their next sign-in enrols a new phone. For the owner
 * resetting staff from Settings → Users (B-12b, `resetStaffTwoFactor` in
 * `src/server/users/`, which checks the owner role and never resets an
 * owner) and for the server console when the owner lost their own phone and
 * backup codes (`npm run auth:reset-2fa`, docs/RUNBOOK_2FA.md).
 */
export async function resetTwoFactor(
  db: DbExecutor,
  context: AuditContext,
  userId: string,
  by: "owner" | "console",
): Promise<ResetTwoFactorResult> {
  return withAudit(db, context, async (tx, audit) => {
    const [person] = await tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!person) {
      audit.record({
        section: "auth",
        action: "two_factor_reset",
        entityType: "user",
        entityId: userId,
        summaryRu: "Сброс 2FA не выполнен: пользователь не найден",
        result: "error",
        errorCode: "NOT_FOUND",
      });
      return { status: "not_found" } as const;
    }
    const endedSessions = await clearTwoFactor(tx, audit, person, by);
    return { status: "ok", name: person.name, endedSessions } as const;
  });
}

/**
 * The reset itself, inside the caller's journalled transaction, with the
 * person's row already locked: authenticator and backup codes deleted, every
 * session ended, `two_factor_reset` journalled. Returns the ended sessions.
 */
export async function clearTwoFactor(
  tx: DbExecutor,
  audit: AuditRecorder,
  person: { id: string; name: string },
  by: "owner" | "console",
): Promise<number> {
  await tx.update(users).set({ totpEnabled: false }).where(eq(users.id, person.id));
  await tx.delete(authTwoFactor).where(eq(authTwoFactor.userId, person.id));
  await tx.delete(authBackupCodes).where(eq(authBackupCodes.userId, person.id));
  const ended = await tx
    .delete(authSessions)
    .where(eq(authSessions.userId, person.id))
    .returning({ id: authSessions.id });
  audit.record({
    section: "auth",
    action: "two_factor_reset",
    entityType: "user",
    entityId: person.id,
    summaryRu: `Сброшена 2FA ${by === "console" ? "с консоли сервера" : "владельцем"}: ${person.name}; завершено сеансов: ${ended.length}; при следующем входе подключит телефон заново`,
  });
  return ended.length;
}
