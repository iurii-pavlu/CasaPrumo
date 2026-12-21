/**
 * Reports → «Журнал и копии» from PostgreSQL (B-39b, docs/BACKEND.md §8.1,
 * §9): one São Paulo day of `audit_events`, the days that have entries, and
 * `backup_runs` shaped for the four backup cards. Owner-only: the repository
 * refuses anyone else before reading (src/server/repositories/db/index.ts).
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { auditEvents, backupRuns, jobRuns, users } from "@/db/schema";
import type { BackupRun } from "@/demo/backups";
import type { AuditDiffLine, AuditEvent } from "@/demo/journal";
import type { LocalizedText } from "@/demo/types";
import type { JournalData } from "@/features/reports/journal-data";
import { messages } from "@/i18n/messages";
import { journalDayEntries, saoPauloDay, type JournalFileEntry } from "@/server/audit/daily-file";
import type { DbExecutor } from "@/server/audit/types";

/** How far back the day list reaches; older days are in the daily journal files (B-39a). */
export const JOURNAL_DAYS_BACK = 90;
/** Backup runs the cards and the restore-test due date need. */
const RUNS_DAYS_BACK = 62;
const TIME_ZONE = "America/Sao_Paulo";

const both = (pick: (m: (typeof messages)["ru"]) => string): LocalizedText => ({
  ru: pick(messages.ru),
  "pt-BR": pick(messages["pt-BR"] as (typeof messages)["ru"]),
});

type ActionKey = keyof (typeof messages)["ru"]["reports"]["actions"];
type ActorKey = keyof (typeof messages)["ru"]["reports"]["actorNames"];

/** The action's label in both languages; a code without words shows as itself. */
export function actionLabel(action: string): LocalizedText {
  if (Object.hasOwn(messages.ru.reports.actions, action))
    return both((m) => m.reports.actions[action as ActionKey]);
  return { ru: action, "pt-BR": action };
}

const display = (value: unknown): string =>
  value === null || value === undefined ? "—" : typeof value === "string" ? value : JSON.stringify(value);

const same = (text: string): LocalizedText => ({ ru: text, "pt-BR": text });

/**
 * The stored `diff` as the drawer's lines: `{ field: { before, after } }`
 * (`diffOf`) gives a line per field; any other object a line per key with its
 * value; anything else one line. Values are already masked by the journal.
 */
export function diffLines(diff: unknown): AuditDiffLine[] | undefined {
  if (diff === null || diff === undefined) return undefined;
  if (typeof diff !== "object" || Array.isArray(diff))
    return [{ field: same("diff"), after: same(display(diff)) }];
  return Object.entries(diff as Record<string, unknown>).map(([field, value]) => {
    const pair =
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length > 0 &&
      Object.keys(value).every((k) => k === "before" || k === "after");
    if (!pair) return { field: same(field), after: same(display(value)) };
    const line = value as { before?: unknown; after?: unknown };
    return {
      field: same(field),
      ...("before" in line ? { before: same(display(line.before)) } : {}),
      after: same("after" in line ? display(line.after) : "—"),
    };
  });
}

/** One stored entry as the screen's row. `names` maps user ids to names. */
export function toAuditEvent(entry: JournalFileEntry, names: ReadonlyMap<string, string>): AuditEvent {
  let actorName: LocalizedText;
  if (entry.actor_type === "user") {
    const name = entry.actor_id ? names.get(entry.actor_id) : undefined;
    actorName = name ? same(name) : both((m) => m.reports.actorNames.removed);
  } else {
    const key = (
      ["system", "job", "webhook", "agent"].includes(entry.actor_type) ? entry.actor_type : "system"
    ) as ActorKey;
    actorName = both((m) => m.reports.actorNames[key]);
  }
  return {
    id: entry.id,
    occurredAt: entry.occurred_at,
    actorType: entry.actor_type as AuditEvent["actorType"],
    actorId: entry.actor_id ?? entry.actor_type,
    actorName,
    section: entry.section as AuditEvent["section"],
    ...(entry.entity_type ? { entity: { type: entry.entity_type, id: entry.entity_id ?? "" } } : {}),
    action: entry.action,
    channel: entry.channel as AuditEvent["channel"],
    actionLabel: actionLabel(entry.action),
    // The journal is written in Russian only (`summary_ru`, §8.1).
    details: same(entry.summary_ru),
    diff: diffLines(entry.diff),
    result: entry.result === "error" ? "error" : "ok",
  };
}

/**
 * The entries a day shows: its daily file's run of the chain (B-39a) from the
 * day's first entry on. The run ends before the next day's first entry, so an
 * entry dated a moment before midnight but written after the day began (a
 * transaction that straddled midnight) shows on the day its file holds it,
 * never on neither. Entries of earlier days not yet in a file sit before the
 * day's first entry and stay on their own day.
 */
export function dayView(entries: readonly JournalFileEntry[], day: string): JournalFileEntry[] {
  const first = entries.find((e) => saoPauloDay(new Date(e.occurred_at)) === day);
  return first ? entries.filter((e) => e.seq >= first.seq) : [];
}

/** Days with entries in the last {@link JOURNAL_DAYS_BACK} days, newest first. */
async function journalDays(db: DbExecutor, today: string): Promise<string[]> {
  const { rows } = await db.execute<{ day: string }>(sql`
    select distinct to_char((${auditEvents.occurredAt} at time zone ${TIME_ZONE})::date, 'YYYY-MM-DD') as day
      from ${auditEvents}
     where ${auditEvents.occurredAt} >= ((${today}::date) - ${JOURNAL_DAYS_BACK}::int)::timestamp at time zone ${TIME_ZONE}
     order by day desc`);
  return rows.map((r) => r.day);
}

/**
 * Backup runs for the cards (src/features/backups/logic.ts). WAL archiving
 * writes a row only when its state changes (B-36a), so while the latest
 * state is healthy the last successful `backup_wal_check` run (every 5
 * minutes) stands for "checked just now"; after a failure the card counts
 * from the last healthy row, as it should.
 */
async function loadRuns(db: DbExecutor, now: Date): Promise<BackupRun[]> {
  const since = new Date(now.getTime() - RUNS_DAYS_BACK * 24 * 3600 * 1000);
  const rows = await db
    .select()
    .from(backupRuns)
    .where(gte(backupRuns.startedAt, since))
    .orderBy(desc(backupRuns.startedAt));
  const verified = rows.filter((r) => r.kind === "verify" && r.status === "ok");
  const runs: BackupRun[] = rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    startedAt: r.startedAt.toISOString(),
    ...(r.finishedAt ? { finishedAt: r.finishedAt.toISOString() } : {}),
    status: r.status === "ok" ? "ok" : r.status === "running" ? "running" : "failed",
    ...(r.sizeBytes !== null ? { sizeBytes: r.sizeBytes } : {}),
    location: r.kind === "offsite" || r.location?.startsWith("offsite") ? "offsite" : "primary",
    ...(r.checksum ? { checksum: r.checksum } : {}),
    ...(r.kind === "verify"
      ? { checksumOk: r.status === "ok" }
      : r.kind === "full" && r.status === "ok"
        ? {
            checksumOk: verified.some(
              (v) =>
                r.finishedAt !== null &&
                v.startedAt >= r.finishedAt &&
                saoPauloDay(v.startedAt) === saoPauloDay(r.startedAt),
            ),
          }
        : {}),
  }));

  const latestWal = rows.find((r) => r.kind === "wal");
  if (!latestWal || latestWal.status === "ok") {
    const [check] = await db
      .select({ finishedAt: jobRuns.finishedAt })
      .from(jobRuns)
      .where(
        and(eq(jobRuns.job, "backup_wal_check"), eq(jobRuns.status, "ok"), gte(jobRuns.startedAt, since)),
      )
      .orderBy(desc(jobRuns.startedAt))
      .limit(1);
    if (check?.finishedAt && (!latestWal || check.finishedAt > latestWal.startedAt))
      runs.push({
        id: "wal-check",
        kind: "wal",
        startedAt: check.finishedAt.toISOString(),
        finishedAt: check.finishedAt.toISOString(),
        status: "ok",
        location: "primary",
      });
  }
  return runs;
}

/**
 * The journal tab's data: the asked day when it has entries or is today,
 * else the newest day with entries (or today when the journal is empty). A
 * day older than the list is shown too when it has entries, so its CSV is
 * the day's entries and not an empty file. The entries are {@link dayView}:
 * the screen and the CSV show them all, not filtered again by date.
 */
export async function loadJournal(
  db: DbExecutor,
  askedDay: string | null,
  now: Date = new Date(),
): Promise<JournalData> {
  const today = saoPauloDay(now);
  const days = await journalDays(db, today);
  let day = days[0] ?? today;
  let entries: JournalFileEntry[] | null = null;
  if (askedDay && (days.includes(askedDay) || askedDay === today)) day = askedDay;
  else if (askedDay && askedDay < today) {
    // A day before the list (a link, or the export of an older day) still shows when it has entries.
    const older = dayView(await journalDayEntries(db, askedDay), askedDay);
    if (older.length > 0) [day, entries] = [askedDay, older];
  }
  entries ??= dayView(await journalDayEntries(db, day), day);
  const userIds = [
    ...new Set(entries.filter((e) => e.actor_type === "user" && e.actor_id).map((e) => e.actor_id!)),
  ];
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  const names = new Map(people.map((p) => [p.id, p.name]));
  return {
    source: "db",
    days: days.includes(day) ? days : [...days, day].sort().reverse(),
    day,
    events: entries.map((e) => toAuditEvent(e, names)),
    runs: await loadRuns(db, now),
    now: now.toISOString(),
  };
}
