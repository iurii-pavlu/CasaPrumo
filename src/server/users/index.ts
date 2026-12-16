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
 * - Every change and its journal entry (section settings) are one
 *   transaction. No password, link or 2FA secret is returned or journalled;
 *   an invitation returns its link once, for the owner to copy.
 */
import { and, asc, eq, like, sql } from "drizzle-orm";
import { authAccounts, authSessions, authTwoFactor, authVerifications, users } from "@/db/schema";
import type { ContractorWork, Role } from "@/demo/types";
import type { InviteInput } from "@/features/settings/users-logic";
import type { Locale } from "@/i18n/config";
import { withAudit, type AuditContext, type DbExecutor } from "../audit";
import {
  invitationExpiries,
  invitationUrl,
  issueInvitation,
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
    readonly code: "FORBIDDEN" | "NOT_FOUND" | "EMAIL_TAKEN" | "NOT_ALLOWED" | "INVALID",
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
    audit.record({
      section: "settings",
      action: "user_deactivated",
      entityType: "user",
      entityId: person.id,
      summaryRu: `Пользователь отключён: ${person.name}; завершено сеансов: ${ended.length}; история сохранена`,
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
