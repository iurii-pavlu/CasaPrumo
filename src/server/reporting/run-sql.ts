/**
 * `run_sql_readonly` for the agents (docs/BACKEND.md §11.1, B-41a): one SELECT
 * over the reporting views, as the person who asked.
 *
 * - The person is read from `users` (active, their role), never taken from the
 *   caller; the transaction gets their row scope (migration 0013), so the
 *   tables' row-level security gives them only their own rows.
 * - The query runs as `casaprumo_agent_<role>` (migration 0023), which may read
 *   only the views of that role: another view, a table or another schema is
 *   refused by PostgreSQL itself.
 * - Read-only transaction, statement timeout, a row limit and a size limit
 *   (`MAX_RESULT_BYTES`), and no advisory lock left on the connection: the query is
 *   wrapped as a subquery and sent with a bound parameter, so PostgreSQL
 *   accepts exactly one statement and a data-changing statement cannot run.
 * - Before every run the database is checked to be safe for it: the agent
 *   roles cannot call set_config() (which would let a query change its own
 *   scope), an advisory lock function or pg_notify() (`GUARDED_FUNCTIONS`),
 *   every view belongs to casaprumo_reporting (so row-level security applies),
 *   and no reporting role is a superuser, bypasses row-level security or owns a
 *   table. Where any fails (e.g. a managed database whose owner is not a
 *   superuser) it refuses with `UNSAFE_DATABASE` and runs nothing.
 *
 * Writes stay `ai_drafts` (invariant 8); nothing here writes.
 */
import { eq, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { Role } from "@/demo/types";
import { roles } from "@/lib/permissions";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { agentRoleOf, REPORTING_SCHEMA, reportingViews } from "./registry";

export type ReportingErrorCode =
  "FORBIDDEN" | "INVALID" | "NOT_ALLOWED" | "TIMEOUT" | "TOO_LARGE" | "UNSAFE_DATABASE";

/** The query did not run, or failed; the message is safe to show to the agent. */
export class ReportingError extends Error {
  readonly code: ReportingErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: ReportingErrorCode, message: string) {
    super(message);
    this.name = "ReportingError";
    this.code = code;
  }
}

export interface ReadonlyResult {
  columns: string[];
  rows: Record<string, unknown>[];
  /** More rows matched than `maxRows` or fit in `MAX_RESULT_BYTES`; only the first are returned. */
  truncated: boolean;
}

export interface ReadonlyOptions {
  /** Rows returned at most (1–1000, default 200). */
  maxRows?: number;
  /** Statement timeout in milliseconds (100–30 000, default 5000). */
  timeoutMs?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LENGTH = 10_000;

/** Removes leading comments and blanks and a trailing semicolon; null when nothing is left. */
export function normalizeQuery(text: string): string | null {
  let q = text.trim();
  for (;;) {
    if (q.startsWith("--")) {
      const end = q.indexOf("\n");
      q = end < 0 ? "" : q.slice(end + 1).trimStart();
    } else if (q.startsWith("/*")) {
      const end = q.indexOf("*/");
      if (end < 0) return null;
      q = q.slice(end + 2).trimStart();
    } else break;
  }
  q = q.replace(/;\s*$/, "").trimEnd();
  return q === "" ? null : q;
}

/** The query must read: it starts with SELECT or WITH and holds no other statement. */
export function checkQuery(text: string): string {
  if (text.length > MAX_LENGTH)
    throw new ReportingError("INVALID", `The query is longer than ${MAX_LENGTH} characters`);
  const q = normalizeQuery(text);
  if (q === null) throw new ReportingError("INVALID", "The query is empty");
  if (!/^(select|with)\b/i.test(q))
    throw new ReportingError("INVALID", "Only one SELECT statement is allowed");
  return q;
}

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Functions an agent role must not be able to call (migration 0023). */
export const GUARDED_FUNCTIONS = [
  "set_config",
  "pg_notify",
  "pg_advisory_lock",
  "pg_advisory_lock_shared",
  "pg_try_advisory_lock",
  "pg_try_advisory_lock_shared",
  "pg_advisory_xact_lock",
  "pg_advisory_xact_lock_shared",
  "pg_try_advisory_xact_lock",
  "pg_try_advisory_xact_lock_shared",
] as const;

/**
 * Refuses a database where an agent query could change its scope, hold a lock
 * or bypass row-level security: an agent role may call a guarded function, a
 * view is not owned by casaprumo_reporting, or casaprumo_reporting or an agent
 * role is a superuser, bypasses row-level security or owns a table.
 */
async function assertSafe(tx: DbExecutor): Promise<void> {
  const { rows } = await tx.execute<{ callable: number; foreign_views: number; strong_roles: number }>(sql`
    with agents as (select oid, rolname from pg_roles where rolname like 'casaprumo\\_agent\\_%')
    select
      (select count(*)::int from agents a cross join pg_proc p
         where p.pronamespace = 'pg_catalog'::regnamespace
           and p.proname = any(${`{${GUARDED_FUNCTIONS.join(",")}}`}::text[])
           and has_function_privilege(a.oid, p.oid, 'EXECUTE')) as callable,
      (select count(*)::int from pg_views
         where schemaname = ${REPORTING_SCHEMA} and viewowner <> 'casaprumo_reporting') as foreign_views,
      (select count(*)::int from pg_roles r
         where (r.rolname = 'casaprumo_reporting' or r.oid in (select oid from agents))
           and (r.rolsuper or r.rolbypassrls
             or exists (select 1 from pg_class c where c.relowner = r.oid and c.relkind in ('r', 'p')))) as strong_roles`);
  const safe = rows[0];
  if (!safe || safe.callable !== 0 || safe.foreign_views !== 0 || safe.strong_roles !== 0)
    throw new ReportingError(
      "UNSAFE_DATABASE",
      "This database cannot run agent queries safely (an agent role may call set_config, an advisory lock or pg_notify, a view is not owned by casaprumo_reporting, or a reporting role is too strong)",
    );
}

/** The answer goes into the agent's prompt: at most this many bytes of JSON. */
export const MAX_RESULT_BYTES = 256 * 1024;

/** The first `maxRows` rows that fit in `MAX_RESULT_BYTES`; `TOO_LARGE` when not even one does. */
export function capped(all: Record<string, unknown>[], maxRows: number, columns: string[]): ReadonlyResult {
  const rows: Record<string, unknown>[] = [];
  let bytes = 2;
  for (const row of all.slice(0, maxRows)) {
    const size =
      Buffer.byteLength(JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? String(v) : v))) + 1;
    if (bytes + size > MAX_RESULT_BYTES) break;
    rows.push(row);
    bytes += size;
  }
  if (rows.length === 0 && all.length > 0)
    throw new ReportingError("TOO_LARGE", `One row of the answer is larger than ${MAX_RESULT_BYTES} bytes`);
  return { columns, rows, truncated: all.length > rows.length };
}

const PG_ERRORS: Record<string, ReportingErrorCode> = {
  "42501": "NOT_ALLOWED", // insufficient_privilege: a view of another role, a table, another schema
  "57014": "TIMEOUT", // query_canceled by statement_timeout
  "25006": "NOT_ALLOWED", // read_only_sql_transaction
  "0A000": "NOT_ALLOWED", // feature_not_supported (e.g. a data-changing WITH in a subquery)
};

export type AgentDb = { transaction: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T> };

/**
 * Runs `fn` for `personId` in its own read-only transaction on `db` (a pool
 * connection as the app's login, a member of casaprumo_app): the person's row
 * scope, the statement timeout and their agent role are set first. Errors of
 * PostgreSQL come back as `ReportingError`.
 */
export async function asAgent<T>(
  db: AgentDb,
  personId: string,
  timeoutMs: number,
  fn: (tx: DbExecutor, role: Role) => Promise<T>,
): Promise<T> {
  if (!UUID.test(personId)) throw new ReportingError("FORBIDDEN", "Unknown person");
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`set transaction read only`);
      const [person] = await tx
        .select({ role: schema.users.role, status: schema.users.status })
        .from(schema.users)
        .where(eq(schema.users.id, personId));
      if (!person || person.status !== "active" || !roles.includes(person.role as Role))
        throw new ReportingError("FORBIDDEN", "Only an active person asks");
      const role = person.role as Role;
      await assertSafe(tx);
      await setRowScope(tx, rowScopeOf({ role, personId }));
      await tx.execute(sql`select set_config('statement_timeout', ${String(timeoutMs)}, true)`);
      await tx.execute(sql.raw(`set local role ${agentRoleOf(role)}`));
      // `fn` runs in a savepoint, so the connection is cleaned below even when it fails.
      let result: { value: T } | undefined;
      let failure: unknown;
      try {
        result = { value: await tx.transaction((sp) => fn(sp, role)) };
      } catch (error) {
        failure = error;
      }
      // Belt and braces: no advisory lock of this session goes back to the pool (the agent roles
      // cannot take one; migration 0023).
      await tx.execute(sql`select pg_advisory_unlock_all()`);
      if (!result) throw failure;
      return result.value;
    });
  } catch (error) {
    if (error instanceof ReportingError) throw error;
    const cause = (error as { cause?: { code?: string; message?: string } }).cause ?? error;
    const pg = cause as { code?: string; message?: string };
    const code: ReportingErrorCode = (pg.code ? PG_ERRORS[pg.code] : undefined) ?? "INVALID";
    throw new ReportingError(code, pg.message ?? "The query failed");
  }
}

/** Runs the agent's query for `personId` (see the file's header). */
export async function runSqlReadonly(
  db: AgentDb,
  personId: string,
  query: string,
  options: ReadonlyOptions = {},
): Promise<ReadonlyResult> {
  const text = checkQuery(query);
  const maxRows = clamp(options.maxRows, 1, 1000, 200);
  const timeoutMs = clamp(options.timeoutMs, 100, 30_000, 5000);
  return asAgent(db, personId, timeoutMs, async (tx) => {
    // A bound parameter makes PostgreSQL take exactly one statement (extended protocol); the
    // newline keeps a trailing line comment of the query from swallowing the bracket.
    const { rows, fields } = (await tx.execute(
      sql`select * from (${sql.raw(text)}\n) as agent_query limit ${maxRows + 1}`,
    )) as unknown as { rows: Record<string, unknown>[]; fields?: { name: string }[] };
    return capped(
      rows,
      maxRows,
      (fields ?? []).map((f) => f.name),
    );
  });
}

/** The views this person's role may read, for the agent's prompt. */
export function describeViews(role: Role): string {
  return reportingViews
    .filter((v) => v.roles.includes(role))
    .map((v) => `${REPORTING_SCHEMA}.${v.name}: one row per ${v.row} (period: ${v.period})`)
    .join("\n");
}
