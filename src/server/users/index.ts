/**
 * The owner's users service (B-12, docs/BACKEND.md §7, docs/PLANNER_DEV.md §4):
 * Settings → «Пользователи и права» on the real `users` table.
 *
 * - Only the owner changes people (Settings is the owner's, ADR 0010); each
 *   function checks the actor's role itself, whatever the caller checked.
 * - Nobody is deleted: a person is deactivated, their sessions and open links
 *   end in the same transaction (access is lost at once), history stays.
 * - The owner role is never invited, and an owner row is never deactivated
 *   from the panel, so the panel cannot lock the company out.
 * - The owner resets a staff member's 2FA and signs their devices out
 *   (B-12b); never an owner's: the owner's own lost phone is the server
 *   console's `npm run auth:reset-2fa` (docs/RUNBOOK_2FA.md).
 * - The owner changes a staff member's role, position and contractor work
 *   (B-12c); never to or from owner. An installer with unfinished visits
 *   keeps the role until the visits are finished or given to someone else.
 *   The role is read from \`users\` on every request, so the change applies
 *   at the person's next click; their sessions stay.
 * - Every change and its journal entry (section settings or auth) are one
 *   transaction. No password, link or 2FA secret is returned or journalled;
 *   an invitation returns its link once, for the owner to copy.
 */
import { and, asc, desc, eq, isNull, like, ne, sql } from "drizzle-orm";
import {
  authAccounts,
  authDevices,
  authSessions,
  authTwoFactor,
  authVerifications,
  jobs,
  telegramLinks,
  telegramRecipients,
  users,
} from "@/db/schema";
import type { ContractorWork, Role } from "@/demo/types";
import type { InviteInput, RoleInput } from "@/features/settings/users-logic";
import type { Locale } from "@/i18n/config";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type DbExecutor } from "../audit";
import {
  clearTwoFactor,
  deviceLabel,
  invitationExpiries,
  invitationUrl,
  issueInvitation,
  liveSession,
  RESET_PREFIX,
  sendInvitationMail,
  voidInvitations,
} from "../auth";

/** One person as the owner's screen gets them (dates as ISO strings). */
export interface UserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  position: string | null;
  status: "invited" | "active" | "inactive";
  locale: Locale;
  contractorWork: ContractorWork[];
  /** A confirmed authenticator app (B-09). */
  totpEnabled: boolean;
  lastLoginAt: string | null;
  /** When the open invitation link expires; null when none is open. */
  inviteExpiresAt: string | null;
}

export class UsersError extends Error {
  constructor(
    readonly code:
      "FORBIDDEN" | "NOT_FOUND" | "EMAIL_TAKEN" | "NOT_ALLOWED" | "INVALID" | "OPEN_JOBS" | "CONFLICT",
    message: string = code,
  ) {
    super(message);
    this.name = "UsersError";
  }
}

/** Who changes people: the signed-in owner (from the session, never from the browser). */
export interface UsersActor {
  id: string;
  role: Role;
}

function assertOwner(actor: UsersActor): void {
  if (actor.role !== "owner") throw new UsersError("FORBIDDEN");
}

const statusOrder = sql`case ${users.status} when 'active' then 0 when 'invited' then 1 else 2 end`;
const roleOrder = sql`case ${users.role} when 'owner' then 0 when 'manager' then 1 when 'installer' then 2 when 'contractor' then 3 else 4 end`;

/** Everyone, owner first, then by status, role and name. */
export async function listUsers(db: DbExecutor, actor: UsersActor): Promise<UserRow[]> {
  assertOwner(actor);
  const [rows, invites] = await Promise.all([
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        position: users.position,
        status: users.status,
        locale: users.locale,
        contractorWork: users.contractorWork,
        // The real state: a confirmed authenticator, not the flag alone (the demo seed sets the flag).
        totpEnabled: sql<boolean>`exists (select 1 from ${authTwoFactor} where ${authTwoFactor.userId} = ${users.id} and ${authTwoFactor.confirmedAt} is not null)`,
        lastLoginAt: users.lastLoginAt,
      })
      .from(users)
      .orderBy(roleOrder, statusOrder, asc(users.name)),
    invitationExpiries(db),
  ]);
  return rows.map((row) => ({
    ...row,
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    inviteExpiresAt: (row.status === "invited" && invites.get(row.id)?.toISOString()) || null,
  }));
}

const invitable = new Set<Role>(["manager", "installer", "contractor", "accountant"]);

export type { InviteInput };

/**
 * Adds the person as invited and makes their link. The e-mail goes out
 * after the transaction (the mock until the mailbox exists); the link comes
 * back once so the owner can pass it on.
 */
export async function inviteUser(
  db: DbExecutor,
  context: AuditContext,
  actor: UsersActor,
  input: InviteInput,
  baseUrl: string,
): Promise<{ user: UserRow; link: string }> {
  assertOwner(actor);
  if (!invitable.has(input.role)) throw new UsersError("INVALID", "role");
  if (input.role !== "contractor" && input.contractorWork.length > 0) throw new UsersError("INVALID", "work");
  const { user, token } = await withAudit(db, context, async (tx, audit) => {
    // The database checks again that this transaction is the active owner's (migration 0032).
    await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actor.id }));
    const [taken] = await tx
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${input.email}`);
    if (taken) throw new UsersError("EMAIL_TAKEN");
    const [row] = await tx
      .insert(users)
      .values({
        name: input.name,
        email: input.email,
        role: input.role,
        position: input.position,
        status: "invited",
        locale: input.locale,
        contractorWork: input.contractorWork,
      })
      .onConflictDoNothing()
      .returning({ id: users.id });
    // Two invitations of one address at the same moment: the other one won.
    if (!row) throw new UsersError("EMAIL_TAKEN");
    const token = await issueInvitation(tx, row.id);
    audit.record({
      section: "settings",
      action: "user_invited",
      entityType: "user",
      entityId: row.id,
      summaryRu: `Приглашён пользователь: ${input.name}, роль ${input.role}; ссылка действует 7 дней`,
      diff: {
        after: {
          role: input.role,
          position: input.position,
          locale: input.locale,
          work: input.contractorWork,
        },
      },
    });
    return { user: row, token };
  });
  const link = invitationUrl(baseUrl, token);
  await sendInvitationMail(input, link);
  const [created] = (await listUsers(db, actor)).filter((u) => u.id === user.id);
  return { user: created!, link };
}

/** A new link for a person who has not accepted yet; the earlier link stops working. */
export async function renewInvitation(
  db: DbExecutor,
  context: AuditContext,
  actor: UsersActor,
  userId: string,
  baseUrl: string,
): Promise<{ link: string }> {
  assertOwner(actor);
  const { person, token } = await withAudit(db, context, async (tx, audit) => {
    const [person] = await tx
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        locale: users.locale,
        status: users.status,
      })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!person) throw new UsersError("NOT_FOUND");
    if (person.status !== "invited") throw new UsersError("NOT_ALLOWED");
    const token = await issueInvitation(tx, person.id);
    audit.record({
      section: "settings",
      action: "invite_renewed",
      entityType: "user",
      entityId: person.id,
      summaryRu: `Новая ссылка-приглашение: ${person.name}; прежняя ссылка больше не действует`,
    });
    return { person, token };
  });
  const link = invitationUrl(baseUrl, token);
  await sendInvitationMail(person, link);
  return { link };
}

/**
 * Turns the person off: status inactive and, in the same transaction, every
 * session ended (half-open ones too) and every open reset or invitation link
 * voided. Their records stay. The owner row is never deactivated here.
 */
export async function deactivateUser(
  db: DbExecutor,
  context: AuditContext,
  actor: UsersActor,
  userId: string,
): Promise<{ endedSessions: number }> {
  assertOwner(actor);
  return withAudit(db, context, async (tx, audit) => {
    // The database checks again that this transaction is the active owner's (migration 0032).
    await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actor.id }));
    const [person] = await tx
      .select({ id: users.id, name: users.name, role: users.role, status: users.status })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!person) throw new UsersError("NOT_FOUND");
    if (person.role === "owner" || person.id === actor.id || person.status === "inactive")
      throw new UsersError("NOT_ALLOWED");
    await tx.update(users).set({ status: "inactive" }).where(eq(users.id, person.id));
    const ended = await tx
      .delete(authSessions)
      .where(eq(authSessions.userId, person.id))
      .returning({ id: authSessions.id });
    await voidInvitations(tx, person.id);
    await tx
      .delete(authVerifications)
      .where(
        and(eq(authVerifications.value, person.id), like(authVerifications.identifier, `${RESET_PREFIX}%`)),
      );
    // Remembered browsers go too: after reactivation every browser is a new device again (B-09b).
    await tx.delete(authDevices).where(eq(authDevices.userId, person.id));
    // No more Telegram to a person without access: the chat is unlinked (row kept), open link codes dropped.
    const unlinked = await tx
      .update(telegramRecipients)
      .set({ unlinkedAt: sql`now()`, unlinkedBy: actor.id })
      .where(and(eq(telegramRecipients.userId, person.id), isNull(telegramRecipients.unlinkedAt)))
      .returning({ id: telegramRecipients.id });
    await tx
      .delete(telegramLinks)
      .where(and(eq(telegramLinks.userId, person.id), isNull(telegramLinks.usedAt)));
    audit.record({
      section: "settings",
      action: "user_deactivated",
      entityType: "user",
      entityId: person.id,
      summaryRu: `Пользователь отключён: ${person.name}; завершено сеансов: ${ended.length}${unlinked.length > 0 ? "; Telegram отвязан" : ""}; история сохранена`,
      diff: { before: { status: person.status }, after: { status: "inactive" } },
    });
    return { endedSessions: ended.length };
  });
}

/**
 * Gives access back. A person who had set a password is active again and
 * signs in as before (2FA included); one who never accepted the invitation
 * goes back to invited and needs a new link («Новая ссылка»).
 */
export async function reactivateUser(
  db: DbExecutor,
  context: AuditContext,
  actor: UsersActor,
  userId: string,
): Promise<{ status: "active" | "invited" }> {
  assertOwner(actor);
  return withAudit(db, context, async (tx, audit) => {
    // The database checks again that this transaction is the active owner's (migration 0032).
    await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actor.id }));
    const [person] = await tx
      .select({ id: users.id, name: users.name, status: users.status })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!person) throw new UsersError("NOT_FOUND");
    if (person.status !== "inactive") throw new UsersError("NOT_ALLOWED");
    const [credential] = await tx
      .select({ id: authAccounts.id })
      .from(authAccounts)
      .where(and(eq(authAccounts.userId, person.id), eq(authAccounts.providerId, "credential")));
    const status = credential ? ("active" as const) : ("invited" as const);
    await tx.update(users).set({ status }).where(eq(users.id, person.id));
    audit.record({
      section: "settings",
      action: "user_reactivated",
      entityType: "user",
      entityId: person.id,
      summaryRu:
        status === "active"
          ? `Пользователь снова включён: ${person.name}`
          : `Пользователь снова включён: ${person.name}; приглашение не принято, нужна новая ссылка`,
      diff: { before: { status: "inactive" }, after: { status } },
    });
    return { status };
  });
}

/** Role names as the journal writes them (Russian, as the owner reads it). */
export const roleNameRu: Record<Role, string> = {
  owner: "Владелец",
  manager: "Менеджер",
  installer: "Монтажник",
  contractor: "Подрядчик",
  accountant: "Бухгалтер",
};

const workNameRu: Record<ContractorWork, string> = { ads: "реклама", content: "контент" };

function sameWorks(a: readonly ContractorWork[], b: readonly ContractorWork[]): boolean {
  return a.length === b.length && a.every((w) => b.includes(w));
}

/**
 * Changes a staff member's role, position and contractor work. Refuses the
 * owner role (either way), the actor, a deactivated person (turn them on
 * first) and an installer who still has unfinished visits («OPEN_JOBS»):
 * the phone app is how a visit is started and finished. Nothing changed:
 * nothing is written (`changed: false`).
 */
export async function changeUserRole(
  db: DbExecutor,
  context: AuditContext,
  actor: UsersActor,
  userId: string,
  input: RoleInput,
): Promise<{ changed: boolean }> {
  assertOwner(actor);
  if (!invitable.has(input.role)) throw new UsersError("INVALID", "role");
  if (input.role === "contractor" ? input.contractorWork.length === 0 : input.contractorWork.length > 0)
    throw new UsersError("INVALID", "work");
  // Nothing to change: nothing written (a journal entry needs a change).
  const [current] = await db
    .select({
      role: users.role,
      status: users.status,
      position: users.position,
      contractorWork: users.contractorWork,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!current) throw new UsersError("NOT_FOUND");
  if (current.role === "owner" || userId === actor.id || current.status === "inactive")
    throw new UsersError("NOT_ALLOWED");
  if (
    current.role === input.role &&
    current.position === input.position &&
    sameWorks(current.contractorWork, input.contractorWork)
  )
    return { changed: false };
  return withAudit(db, context, async (tx, audit) => {
    // The database checks again that this transaction is the active owner's (migration 0032).
    await setRowScope(tx, rowScopeOf({ role: actor.role, personId: actor.id }));
    const [person] = await tx
      .select({
        id: users.id,
        name: users.name,
        role: users.role,
        status: users.status,
        position: users.position,
        contractorWork: users.contractorWork,
      })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!person) throw new UsersError("NOT_FOUND");
    if (person.role === "owner" || person.id === actor.id || person.status === "inactive")
      throw new UsersError("NOT_ALLOWED");
    const before = { role: person.role, position: person.position, contractorWork: person.contractorWork };
    const after = { role: input.role, position: input.position, contractorWork: input.contractorWork };
    const sameWork = sameWorks(before.contractorWork, after.contractorWork);
    if (person.role === "installer" && input.role !== "installer") {
      const [open] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.installerId, person.id), isNull(jobs.finishedAt), isNull(jobs.deletedAt)))
        .limit(1);
      if (open) throw new UsersError("OPEN_JOBS");
    }
    await tx.update(users).set(after).where(eq(users.id, person.id));
    const parts = [
      before.role !== after.role && `роль ${roleNameRu[before.role]} → ${roleNameRu[after.role]}`,
      before.position !== after.position && `должность «${before.position ?? ""}» → «${after.position}»`,
      !sameWork &&
        after.role === "contractor" &&
        `направления: ${after.contractorWork.map((w) => workNameRu[w]).join(", ")}`,
    ].filter(Boolean);
    audit.record({
      section: "settings",
      action: "user_role_changed",
      entityType: "user",
      entityId: person.id,
      summaryRu: `Изменены роль и должность: ${person.name}; ${parts.join("; ")}`,
      diff: { before, after },
    });
    return { changed: true };
  });
}

// ── Staff 2FA and devices (B-12b) ─────────────────────────────────────────

/** One signed-in device of a staff member, as the owner's screen gets it. */
export interface StaffDeviceRow {
  id: string;
  userId: string;
  /** "Chrome · Windows", or "" when the browser was not recognised. */
  label: string;
  ip: string | null;
  signedInAt: string;
  lastActiveAt: string;
}

/**
 * Locks a staff member's row for a change by the owner: refuses an unknown
 * id, an owner (the owner's own security is on «Безопасность» and the server
 * console) and the actor themselves.
 */
async function lockStaff(tx: DbExecutor, actor: UsersActor, userId: string) {
  const [person] = await tx
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");
  if (!person) throw new UsersError("NOT_FOUND");
  if (person.role === "owner" || person.id === actor.id) throw new UsersError("NOT_ALLOWED");
  return person;
}

/**
 * The devices where staff are signed in (completed sessions within their
 * deadlines), most recently used first. Owners' own devices are not listed:
 * each owner manages theirs on «Безопасность».
 */
export async function listStaffDevices(db: DbExecutor, actor: UsersActor): Promise<StaffDeviceRow[]> {
  assertOwner(actor);
  const rows = await db
    .select({
      id: authSessions.id,
      userId: authSessions.userId,
      userAgent: authSessions.userAgent,
      ip: authSessions.ipAddress,
      signedInAt: authSessions.twoFactorAt,
      lastActiveAt: authSessions.updatedAt,
    })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(and(ne(users.role, "owner"), liveSession()))
    .orderBy(desc(authSessions.updatedAt));
  return rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    label: deviceLabel(row.userAgent),
    ip: row.ip,
    signedInAt: row.signedInAt!.toISOString(),
    lastActiveAt: row.lastActiveAt.toISOString(),
  }));
}

/** Signs one staff device out: its next request opens the login screen. */
export async function endStaffSession(
  db: DbExecutor,
  context: AuditContext,
  actor: UsersActor,
  sessionId: string,
): Promise<{ ended: number }> {
  assertOwner(actor);
  return withAudit(db, context, async (tx, audit) => {
    const [session] = await tx
      .select({ userId: authSessions.userId, userAgent: authSessions.userAgent })
      .from(authSessions)
      .where(eq(authSessions.id, sessionId));
    if (!session) throw new UsersError("NOT_FOUND");
    const person = await lockStaff(tx, actor, session.userId);
    const ended = await tx
      .delete(authSessions)
      .where(and(eq(authSessions.id, sessionId), eq(authSessions.userId, person.id)))
      .returning({ id: authSessions.id });
    if (ended.length === 0) throw new UsersError("NOT_FOUND");
    audit.record({
      section: "auth",
      action: "session_ended",
      entityType: "user",
      entityId: person.id,
      summaryRu: `Владелец завершил сеанс: ${person.name}; ${deviceLabel(session.userAgent) || "браузер не распознан"}`,
    });
    return { ended: ended.length };
  });
}

/** Signs a staff member out on every device, half-open sign-ins included. */
export async function endAllStaffSessions(
  db: DbExecutor,
  context: AuditContext,
  actor: UsersActor,
  userId: string,
): Promise<{ ended: number }> {
  assertOwner(actor);
  return withAudit(db, context, async (tx, audit) => {
    const person = await lockStaff(tx, actor, userId);
    const ended = await tx
      .delete(authSessions)
      .where(eq(authSessions.userId, person.id))
      .returning({ id: authSessions.id });
    audit.record({
      section: "auth",
      action: "session_ended",
      entityType: "user",
      entityId: person.id,
      summaryRu: `Владелец завершил все сеансы: ${person.name}; завершено сеансов: ${ended.length}`,
    });
    return { ended: ended.length };
  });
}

/**
 * «Сбросить 2FA» (B-09b part 2): clears a staff member's authenticator and
 * backup codes and signs them out everywhere; their next sign-in sets up a
 * phone again. Never for an owner (the console step, docs/RUNBOOK_2FA.md).
 */
export async function resetStaffTwoFactor(
  db: DbExecutor,
  context: AuditContext,
  actor: UsersActor,
  userId: string,
): Promise<{ endedSessions: number }> {
  assertOwner(actor);
  return withAudit(db, context, async (tx, audit) => {
    const person = await lockStaff(tx, actor, userId);
    const endedSessions = await clearTwoFactor(tx, audit, person, "owner");
    return { endedSessions };
  });
}
