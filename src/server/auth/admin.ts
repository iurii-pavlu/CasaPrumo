/**
 * Setting a password from the server's console (B-08), for the first owner
 * account and for local development, until invitations exist (B-12):
 *   npm run auth:set-password -- iurii@casaprumo.example
 * An invited person becomes active (the password is their acceptance); a
 * deactivated one is refused. Every device of the person is signed out.
 */
import { eq } from "drizzle-orm";
import { authSessions, users } from "@/db/schema";
import { systemContext, withAudit, type DbExecutor } from "../audit";
import { hashPassword } from "./password";
import { passwordProblem, storePassword } from "./service";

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
