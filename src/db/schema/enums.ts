/**
 * PostgreSQL enums of core schema part 1 (B-02). Values match the Phase A types
 * they replace (src/demo/types.ts, src/demo/journal.ts, src/demo/backups.ts,
 * src/lib/permissions.ts); `enums.test.ts` keeps the role, module and locale
 * lists equal to the app's. Adding a value later is a forward-only
 * `ALTER TYPE … ADD VALUE` migration.
 */
import { pgEnum } from "drizzle-orm/pg-core";

export const userRole = pgEnum("user_role", ["owner", "manager", "installer", "contractor", "accountant"]);

/** Modules of the role matrix (`ShellPage` in src/lib/permissions.ts). */
export const appModule = pgEnum("app_module", [
  "goals",
  "orders",
  "jobs",
  "finance",
  "team",
  "marketing",
  "metrics",
  "social",
  "partners",
  "mailing",
  "reports",
  "partner-panel",
  "settings",
]);

/** «Приглашён», «Активен», «Отключён» in Settings → Пользователи и права. */
export const userStatus = pgEnum("user_status", ["invited", "active", "inactive"]);

export const userLocale = pgEnum("user_locale", ["ru", "pt-BR"]);

/** docs/BACKEND.md §8.1 */
export const auditActorType = pgEnum("audit_actor_type", ["user", "system", "job", "webhook", "agent"]);

export const auditSection = pgEnum("audit_section", [
  "goals",
  "orders",
  "jobs",
  "finance",
  "team",
  "marketing",
  "social",
  "partners",
  "mailing",
  "reports",
  "settings",
  "auth",
]);

export const auditChannel = pgEnum("audit_channel", ["web", "phone", "api", "webhook", "schedule", "agent"]);

export const auditResult = pgEnum("audit_result", ["ok", "error"]);

/** `job_runs.status` (B-07) and `backup_runs.status` (B-36): same words as the Phase A backup cards. */
export const runStatus = pgEnum("run_status", ["running", "ok", "failed"]);

/** docs/BACKEND.md §9 */
export const backupKind = pgEnum("backup_kind", ["full", "wal", "files", "verify", "restore_test"]);
