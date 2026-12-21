/**
 * What Reports → «Журнал и копии» shows (S-21, B-39b): one day of the
 * activity journal, the days that have entries, and the backup runs behind
 * the four cards. The demo set holds every demo day at once and the screen
 * filters it; with the database the server sends the asked day only, and
 * changing the day asks the server again (`?day=`).
 */
import type { BackupRun } from "@/demo/backups";
import type { AuditEvent } from "@/demo/journal";

export interface JournalData {
  source: "demo" | "db";
  /** Days that have entries, newest first (YYYY-MM-DD, São Paulo). */
  days: readonly string[];
  /** The day shown. */
  day: string;
  /** The day's entries (the demo: every demo day). */
  events: readonly AuditEvent[];
  runs: readonly BackupRun[];
  /** The screen's clock: the demo's fixed instant, or the server's now. */
  now: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A day asked for in the address, or null when it is not a plain YYYY-MM-DD date. */
export function parseJournalDay(value: string | null | undefined): string | null {
  if (!value || !DAY.test(value)) return null;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : value;
}
