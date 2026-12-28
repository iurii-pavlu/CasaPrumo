/**
 * Row-level access (B-11, docs/BACKEND.md §1 invariant 6, §7): which rows of
 * a module one person may read. Two layers, the same rules:
 *
 * 1. The repositories (`dbRepositories(db, scope)`): a section a role never
 *    reads is refused, and the rows are filtered in the query (an installer's
 *    own jobs, own tasks for everyone but the owner).
 * 2. PostgreSQL row-level security (migration 0013): every read and write runs
 *    in a transaction that names the person (`withRowScope`), and the policies
 *    of the business tables check it. A transaction that names nobody sees no
 *    rows of those tables, so a forgotten scope fails closed.
 *
 * The role matrix (B-10) still decides which modules open; this decides the
 * rows inside them. docs/adr/0011-row-level-security.md.
 */
import { sql } from "drizzle-orm";
import type { Role } from "@/demo/types";
import type { DbExecutor } from "@/server/audit/types";
import type { Repositories } from "@/server/repositories/types";
import { AccessDenied } from "./errors";

/** Who the rows are read for: a person with their role, or the system (jobs, webhooks). */
export type RowScope =
  | { role: Role; personId: string }
  /** Background jobs, webhooks and admin scripts that act for the company, not for a person. */
  | { role: "system"; personId: null };

/** Background work (pg-boss jobs, the Pix webhook): every row, as the company. */
export const systemScope: RowScope = { role: "system", personId: null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The scope of a signed-in person (the session's role and id, never the browser's). */
export function rowScopeOf(person: { role: Role; personId: string }): RowScope {
  if (!UUID.test(person.personId))
    throw new Error(`rowScopeOf: person id "${person.personId}" is not a user id`);
  return { role: person.role, personId: person.personId };
}

/** Sections of the repositories (one per screen data set). */
export type RowSection = Exclude<keyof Repositories, "source">;

/**
 * Sections a role whose rows are limited may read at all. Installers read their
 * own jobs (the phone app, B-21a); contractors their own panel (campaigns, C-15),
 * own tasks (Goals) and own posts (Social, A-34b). The other roles see whole modules, as far as the role
 * matrix opens them.
 */
const limitedSections: Partial<Record<RowScope["role"], readonly RowSection[]>> = {
  installer: ["jobs"],
  contractor: ["contractor", "goals", "social"],
};

/** Whether `scope` may read `section` at all; the rows inside are filtered further. */
export function canReadSection(scope: RowScope, section: RowSection): boolean {
  const only = limitedSections[scope.role];
  return only === undefined || only.includes(section);
}

/** Refuses a section the scope may never read (403, as the gates). */
export function assertSection(scope: RowScope, section: RowSection): void {
  if (!canReadSection(scope, section)) throw new AccessDenied(403);
}

/** Everyone's tasks: the owner and the system; everyone else reads own tasks (docs/03_screens.md §8). */
export function seesEveryonesTasks(scope: RowScope): boolean {
  return scope.role === "owner" || scope.role === "system";
}

/** The person whose jobs are the only ones the scope reads, or null for every job. */
export function ownJobsOf(scope: RowScope): string | null {
  return scope.role === "installer" ? scope.personId : null;
}

/**
 * Names the person for the policies of migration 0013, until the end of the
 * transaction `tx` (set_config(…, true)): the pooled connection forgets it at
 * COMMIT or ROLLBACK, so it never reaches the next request. Outside a
 * transaction it would last one statement only, so call it in one.
 */
export async function setRowScope(tx: DbExecutor, scope: RowScope): Promise<void> {
  if (scope.role !== "system" && !UUID.test(scope.personId))
    throw new Error("setRowScope: a person's scope needs their user id");
  await tx.execute(
    sql`select set_config('casaprumo.scope_role', ${scope.role}, true), set_config('casaprumo.scope_user', ${scope.personId ?? ""}, true)`,
  );
}

/**
 * Runs `fn` in a transaction (a savepoint inside an open one) whose rows are
 * limited to `scope`. Every repository read goes through it. Inside an open
 * transaction the scope outlives the savepoint (set_config is local to the
 * transaction, not to the savepoint) until the next scope or the end of the
 * transaction; it never reaches another transaction.
 */
export function withRowScope<T>(
  db: DbExecutor,
  scope: RowScope,
  fn: (tx: DbExecutor) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await setRowScope(tx, scope);
    return fn(tx);
  });
}
