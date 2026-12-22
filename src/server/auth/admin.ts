/**
 * Setting a password from the server's console (B-08), for the first owner
 * account and for local development, until invitations exist (B-12):
 *   npm run auth:set-password -- iurii@casaprumo.example
 * An invited person becomes active (the password is their acceptance); a
 * deactivated one is refused. Every device of the person is signed out.
 */
import { eq, sql } from "drizzle-orm";
import { authSessions, users } from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { systemContext, withAudit, type DbExecutor } from "../audit";
import { hashPassword } from "./password";
import { passwordProblem, storePassword } from "./service";
import { resetTwoFactor } from "./two-factor";

export type SetPasswordResult =
  | { status: "ok"; name: string; activated: boolean }
  | { status: "not_found" | "deactivated" | "weak_password" };

export async function setPasswordFromConsole(
  db: DbExecutor,
  emailInput: string,
  password: string,
): Promise<SetPasswordResult> {
  if (passwordProblem(password)) return { status: "weak_password" };
  const email = emailInput.trim().toLowerCase();
  const [person] = await db
    .select({ id: users.id, name: users.name, status: users.status })
    .from(users)
    .where(eq(users.email, email));
  if (!person) return { status: "not_found" };
  if (person.status === "inactive") return { status: "deactivated" };
  const passwordHash = await hashPassword(password);
  const activated = person.status === "invited";
  await withAudit(db, systemContext("system"), async (tx, audit) => {
    // A console command marks its writes as the server's (S5b: unmarked writes are refused).
    await setRowScope(tx, systemScope);
    await storePassword(tx, person.id, passwordHash);
    if (activated) await tx.update(users).set({ status: "active" }).where(eq(users.id, person.id));
    const ended = await tx
      .delete(authSessions)
      .where(eq(authSessions.userId, person.id))
      .returning({ id: authSessions.id });
    audit.record({
      section: "auth",
      action: "password_set",
      entityType: "user",
      entityId: person.id,
      summaryRu: `Пароль задан с консоли сервера: ${person.name}${activated ? "; приглашение принято" : ""}; завершено сеансов: ${ended.length}`,
    });
  });
  return { status: "ok", name: person.name, activated };
}

export type ResetTwoFactorFromConsoleResult =
  { status: "ok"; name: string; endedSessions: number } | { status: "not_found" };

/**
 * Clears a person's 2FA from the server's console (B-09): the owner who lost
 * the phone and the backup codes (docs/RUNBOOK_2FA.md), or anyone while the
 * Settings button (B-09b) is not there yet. Every device of the person is
 * signed out; the next sign-in enrols a new phone.
 */
export async function resetTwoFactorFromConsole(
  db: DbExecutor,
  emailInput: string,
): Promise<ResetTwoFactorFromConsoleResult> {
  const email = emailInput.trim().toLowerCase();
  const [person] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (!person) return { status: "not_found" };
  return resetTwoFactor(db, systemContext("system"), person.id, "console");
}

export type CreateOwnerResult =
  | { status: "ok"; id: string; name: string; email: string }
  | { status: "owner_exists" | "email_taken" | "weak_password" | "bad_email" | "bad_name" };

/** A plain e-mail address: one @, a dot in the domain, no spaces. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The first owner of a new installation (B-45, docs/RUNBOOK_INSTALL.md `owner:create`): there is
 * no default password and no sign-up page, so the owner account is made once from the server's
 * console. Refused as soon as any owner exists (active, invited or deactivated): later people come
 * through Settings → «Пользователи и права» (B-12), and a lost password or phone through
 * `auth:set-password` and `auth:reset-2fa`. The account is active with the given password; Google
 * Authenticator is set up at its first sign-in (B-09). One run at a time (an advisory lock), so
 * two consoles cannot both make an owner. Journalled as `owner_created`.
 */
export async function createFirstOwner(
  db: DbExecutor,
  input: { name: string; email: string; password: string; locale: "ru" | "pt-BR" },
): Promise<CreateOwnerResult> {
  const name = input.name.trim().replace(/\s+/g, " ");
  const email = input.email.trim().toLowerCase();
  if (name.length < 2 || name.length > 120) return { status: "bad_name" };
  if (!EMAIL.test(email) || email.length > 254) return { status: "bad_email" };
  if (passwordProblem(input.password)) return { status: "weak_password" };
  const passwordHash = await hashPassword(input.password);
  try {
    return await withAudit(db, systemContext("system"), async (tx, audit) => {
      await setRowScope(tx, systemScope);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('casa-prumo:owner-create'))`);
      const [owner] = await tx.select({ id: users.id }).from(users).where(eq(users.role, "owner")).limit(1);
      if (owner) throw new OwnerRefused("owner_exists");
      const [taken] = await tx
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`);
      if (taken) throw new OwnerRefused("email_taken");
      const [row] = await tx
        .insert(users)
        .values({ name, email, role: "owner", status: "active", locale: input.locale })
        .returning({ id: users.id });
      await storePassword(tx, row.id, passwordHash);
      audit.record({
        section: "auth",
        action: "owner_created",
        entityType: "user",
        entityId: row.id,
        summaryRu: `Первый владелец создан с консоли сервера: ${name}`,
        diff: { after: { role: "owner", locale: input.locale } },
      });
      return { status: "ok", id: row.id, name, email } as const;
    });
  } catch (error) {
    // A refusal writes nothing: the transaction (and its journal entry) is rolled back.
    if (error instanceof OwnerRefused) return { status: error.status };
    throw error;
  }
}

class OwnerRefused extends Error {
  readonly status: "owner_exists" | "email_taken";

  constructor(status: "owner_exists" | "email_taken") {
    super(status);
    this.status = status;
  }
}
