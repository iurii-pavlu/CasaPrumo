/**
 * The only way screens read the activity journal and the backup runs. Both
 * go through `canSeeJournal` of the shared role matrix, so a role without
 * access gets no rows even if a screen forgets to hide a tab. Phase B keeps
 * the same check in the journal service and adds Postgres rights
 * (docs/BACKEND.md §7, §8.1, §9).
 */
import { backupRuns, type BackupRun } from "@/demo/backups";
import { auditEvents, type AuditEvent } from "@/demo/journal";
import type { Role } from "@/demo/types";
import { canSeeJournal } from "@/lib/permissions";

const none: readonly never[] = Object.freeze([]);

/** Journal events a role may read: all of them for the owner, none otherwise. */
export function journalFor(role: Role): readonly AuditEvent[] {
  return canSeeJournal(role) ? auditEvents : none;
}

/** Backup runs a role may read: all of them for the owner, none otherwise. */
export function backupRunsFor(role: Role): readonly BackupRun[] {
  return canSeeJournal(role) ? backupRuns : none;
}
