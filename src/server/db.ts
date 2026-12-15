/**
 * The app's own database connection (B-03, docs/BACKEND.md §8.1, §14):
 * least privilege. The app logs in as APP_DB_USER, a member of the group role
 * `casaprumo_app` (migration 0002), which may read and write business tables
 * but only SELECT and INSERT on `audit_events`. DATABASE_URL, the owner of the
 * tables, is for migrations and admin scripts only.
 */
import { sql } from "drizzle-orm";
import { createDb, type Database } from "@/db/client";
import type { DbExecutor } from "./audit/types";

/** A pool on APP_DATABASE_URL. The caller ends it with `db.$client.end()`. */
export function createAppDb(url = process.env.APP_DATABASE_URL ?? "", max = 10): Database {
  if (!url)
    throw new Error(
      "APP_DATABASE_URL is empty: run `npm run db:up` (fills it in .env) and `npm run db:migrate` (creates the login).",
    );
  return createDb(url, max);
}

/**
 * Refuses to run as a role that could rewrite the journal: a superuser, the
 * owner of `audit_events` (or a member of its owner), a role with UPDATE,
 * DELETE or TRUNCATE on it (on any column too), one outside `casaprumo_app`,
 * or a database whose append-only triggers are switched off. Call once at
 * start-up of the app and the worker.
 */
export async function assertAppRole(db: DbExecutor): Promise<void> {
  const { rows } = await db.execute<{
    user: string;
    superuser: boolean;
    owner: boolean;
    can_change: boolean;
    member: boolean;
    guarded: boolean;
    preset_scope: boolean;
  }>(sql`
    select current_user as "user",
           r.rolsuper or r.rolbypassrls as superuser,
           pg_has_role(current_user, c.relowner, 'MEMBER') as owner,
           has_table_privilege(c.oid, 'UPDATE') or has_table_privilege(c.oid, 'DELETE')
             or has_table_privilege(c.oid, 'TRUNCATE') or has_any_column_privilege(c.oid, 'UPDATE') as can_change,
           pg_has_role(current_user, 'casaprumo_app', 'MEMBER') as member,
           (select count(*) from pg_trigger t
             where t.tgrelid = c.oid and t.tgenabled <> 'D'
               and t.tgname in ('audit_events_no_update_delete', 'audit_events_no_truncate')) = 2 as guarded,
           coalesce(current_setting('casaprumo.scope_role', true), '') <> ''
             or coalesce(current_setting('casaprumo.scope_user', true), '') <> '' as preset_scope
      from pg_roles r, pg_class c
     where r.rolname = current_user and c.oid = to_regclass('public.audit_events')`);
  const role = rows[0];
  if (!role) throw new Error("assertAppRole: audit_events not found; run `npm run db:migrate`.");
  const problems = [
    role.superuser && "is a superuser",
    role.owner && "owns audit_events",
    role.can_change && "may change audit_events",
    !role.member && "is not a member of casaprumo_app",
    !role.guarded && "would write to audit_events with its append-only triggers off",
    // A row scope set for the whole session (connection option or ALTER ROLE … SET) would turn
    // "no scope, no rows" into a standing scope (B-11, migration 0013).
    role.preset_scope && "starts every session with a row scope already set",
  ].filter(Boolean);
  if (problems.length > 0)
    throw new Error(
      `The app must not connect as "${role.user}": it ${problems.join(", ")}. Use APP_DATABASE_URL (APP_DB_USER).`,
    );
}
