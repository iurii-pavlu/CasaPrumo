/**
 * Journal filters and the daily CSV of Reports → Журнал (S-21,
 * docs/BACKEND.md §8.1, §8.3). Pure functions; the screen only renders.
 */
import type { Locale } from "@/i18n/config";
import { localDate, localTime } from "@/features/backups/logic";
import type { AuditAction, AuditEvent, AuditSection } from "@/demo/journal";
import { toCsv } from "@/lib/csv";

/** Action types of the mockup's «Действие» filter, plus backups and jobs. */
export const actionGroups = ["changes", "payments", "logins", "ai", "system"] as const;
export type ActionGroup = (typeof actionGroups)[number];

const groupOf: Partial<Record<AuditAction, ActionGroup>> = {
  create: "changes",
  update: "changes",
  delete: "changes",
  approve: "changes",
  reject: "changes",
  send_prepared: "changes",
  export: "changes",
  payment_received: "payments",
  login: "logins",
  login_failed: "logins",
  ai_answer: "ai",
  ai_draft: "ai",
  webhook_received: "system",
  job_run: "system",
  backup: "system",
  restore_test: "system",
  logout: "logins",
  audit_chain_check: "system",
};

/** The filter group of an action; a code the screen does not know yet counts as a change. */
export function actionGroup(action: AuditAction): ActionGroup {
  return groupOf[action] ?? "changes";
}

export interface JournalFilter {
  /**
   * YYYY-MM-DD in São Paulo time, or "all" when the events already are one
   * day's entries as its daily file holds them (the database, B-39b), which
   * can include an entry dated a moment before midnight.
   */
  day: string;
  actorId: string | "all";
  section: AuditSection | "all";
  group: ActionGroup | "all";
}

/** Events of one day matching every filter, newest first. Filters combine with AND. */
export function filterJournal(events: readonly AuditEvent[], filter: JournalFilter): AuditEvent[] {
  return events
    .filter((e) => filter.day === "all" || localDate(e.occurredAt) === filter.day)
    .filter((e) => filter.actorId === "all" || e.actorId === filter.actorId)
    .filter((e) => filter.section === "all" || e.section === filter.section)
    .filter((e) => filter.group === "all" || actionGroup(e.action) === filter.group)
    .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());
}

/** Days that have events, newest first. */
export function journalDays(events: readonly AuditEvent[]): string[] {
  return [...new Set(events.map((e) => localDate(e.occurredAt)))].sort().reverse();
}

/** People and services that appear in the journal, in first-seen order. */
export function journalActors(events: readonly AuditEvent[]): AuditEvent[] {
  const seen = new Map<string, AuditEvent>();
  for (const e of events) if (!seen.has(e.actorId)) seen.set(e.actorId, e);
  return [...seen.values()];
}

/** Sections that appear in the journal, in first-seen order. */
export function journalSections(events: readonly AuditEvent[]): AuditSection[] {
  return [...new Set(events.map((e) => e.section))];
}

export interface CsvLabels {
  headers: readonly [string, string, string, string, string, string, string];
  section: (section: AuditSection) => string;
  channel: (channel: AuditEvent["channel"]) => string;
  result: (result: AuditEvent["result"]) => string;
}

/**
 * The day's journal as CSV (§8.3): semicolon-separated with a UTF-8 BOM, so
 * Excel in Brazil and Russia opens it with accents and Cyrillic intact.
 * Oldest first, like the nightly file.
 */
export function journalCsv(events: readonly AuditEvent[], locale: Locale, labels: CsvLabels): string {
  const rows = [...events]
    .sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime())
    .map((e) => [
      `${localDate(e.occurredAt)} ${localTime(e.occurredAt)}`,
      e.actorName[locale],
      labels.section(e.section),
      e.actionLabel[locale],
      e.details[locale],
      labels.channel(e.channel),
      labels.result(e.result),
    ]);
  return toCsv([labels.headers, ...rows]);
}

/** File name of the day's export, e.g. casa-prumo-journal-2026-12-07.csv. */
export function journalFileName(day: string): string {
  return `casa-prumo-journal-${day}.csv`;
}
