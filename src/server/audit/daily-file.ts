/**
 * The daily journal file (docs/BACKEND.md §8.3, B-39a): every night the
 * worker writes yesterday's journal entries to the file storage, as
 * `journal/YYYY/MM/YYYY-MM-DD.jsonl.gz` (every stored field, hashes included,
 * one entry per line, in chain order) and a readable `YYYY-MM-DD.csv`. The
 * file storage is copied offsite every night (B-36b), so these files are the
 * outside copy of the journal that the hash chain alone cannot give: a cut-off
 * tail or a rewritten day shows against them (verify.ts).
 *
 * Days are São Paulo calendar days. A day already written is never written
 * again: an identical file is only confirmed, a different one is refused and
 * journalled as an error, so a changed journal can never replace its copy.
 * Each written day gets one journal entry (`export`, entity `journal_file`)
 * with the entry count and the first and last hash; days missed while the
 * worker was down are written on the next run, within {@link LOOKBACK_DAYS}.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { and, asc, gte, lt, sql } from "drizzle-orm";
import { auditEvents } from "@/db/schema";
import type { FileStorage } from "@/server/files/storage";
import { toCsv } from "@/lib/csv";
import { recordAuditEvent } from "./journal";
import type { AuditContext, DbExecutor } from "./types";

/** How far back a run looks for days without a file (the worker may have been down). */
export const LOOKBACK_DAYS = 35;

const TIME_ZONE = "America/Sao_Paulo";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The São Paulo calendar day of an instant, e.g. 2026-12-07. */
export function saoPauloDay(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

/** Storage keys of one day's files. */
export function journalFileKeys(day: string): { jsonl: string; csv: string } {
  if (!DAY.test(day)) throw new Error(`Not a day: ${day}`);
  const [year, month] = day.split("-");
  const base = `journal/${year}/${month}/${day}`;
  return { jsonl: `${base}.jsonl.gz`, csv: `${base}.csv` };
}

/** One journal entry as stored, in the file's field names (the database's columns). */
export interface JournalFileEntry {
  seq: number;
  id: string;
  occurred_at: string;
  local_time: string;
  actor_type: string;
  actor_id: string | null;
  actor_role: string | null;
  section: string;
  entity_type: string | null;
  entity_id: string | null;
  action: string;
  channel: string;
  summary_ru: string;
  diff: unknown;
  request_id: string | null;
  ip: string | null;
  user_agent: string | null;
  result: string;
  error_code: string | null;
  prev_hash: string | null;
  hash: string;
}

/** Start (inclusive) and end (exclusive) of a São Paulo day, as SQL over `occurred_at`. */
function dayRange(day: string) {
  return and(
    gte(auditEvents.occurredAt, sql`(${day}::date)::timestamp at time zone ${TIME_ZONE}`),
    lt(auditEvents.occurredAt, sql`((${day}::date) + 1)::timestamp at time zone ${TIME_ZONE}`),
  );
}

/** The day's entries in chain order. */
export async function journalDayEntries(db: DbExecutor, day: string): Promise<JournalFileEntry[]> {
  if (!DAY.test(day)) throw new Error(`Not a day: ${day}`);
  const rows = await db
    .select({
      seq: auditEvents.seq,
      id: auditEvents.id,
      occurredAt: auditEvents.occurredAt,
      localTime: sql<string>`to_char(${auditEvents.localTime}, 'YYYY-MM-DD"T"HH24:MI:SS.MS')`,
      actorType: auditEvents.actorType,
      actorId: auditEvents.actorId,
      actorRole: auditEvents.actorRole,
      section: auditEvents.section,
      entityType: auditEvents.entityType,
      entityId: auditEvents.entityId,
      action: auditEvents.action,
      channel: auditEvents.channel,
      summaryRu: auditEvents.summaryRu,
      diff: auditEvents.diff,
      requestId: auditEvents.requestId,
      ip: auditEvents.ip,
      userAgent: auditEvents.userAgent,
      result: auditEvents.result,
      errorCode: auditEvents.errorCode,
      prevHash: auditEvents.prevHash,
      hash: auditEvents.hash,
    })
    .from(auditEvents)
    .where(dayRange(day))
    .orderBy(asc(auditEvents.seq));
  return rows.map((r) => ({
    seq: r.seq,
    id: r.id,
    occurred_at: r.occurredAt.toISOString(),
    local_time: r.localTime,
    actor_type: r.actorType,
    actor_id: r.actorId,
    actor_role: r.actorRole,
    section: r.section,
    entity_type: r.entityType,
    entity_id: r.entityId,
    action: r.action,
    channel: r.channel,
    summary_ru: r.summaryRu,
    diff: r.diff ?? null,
    request_id: r.requestId,
    ip: r.ip,
    user_agent: r.userAgent,
    result: r.result,
    error_code: r.errorCode,
    prev_hash: r.prevHash,
    hash: r.hash,
  }));
}

/** One JSON object per line, `\n` after each, in chain order. */
export function journalJsonl(entries: readonly JournalFileEntry[]): string {
  return entries.map((e) => `${JSON.stringify(e)}\n`).join("");
}

const CSV_HEADER = [
  "occurred_at_utc",
  "local_time",
  "seq",
  "actor_type",
  "actor_role",
  "actor_id",
  "section",
  "action",
  "entity_type",
  "entity_id",
  "channel",
  "summary_ru",
  "result",
  "error_code",
  "hash",
] as const;

/** The readable copy: the CSV writer of every export (BOM, semicolons, formula guard), no diff. */
export function journalFileCsv(entries: readonly JournalFileEntry[]): string {
  return toCsv([
    CSV_HEADER,
    ...entries.map((e) => [
      e.occurred_at,
      e.local_time.replace("T", " "),
      String(e.seq),
      e.actor_type,
      e.actor_role ?? "",
      e.actor_id ?? "",
      e.section,
      e.action,
      e.entity_type ?? "",
      e.entity_id ?? "",
      e.channel,
      e.summary_ru,
      e.result,
      e.error_code ?? "",
      e.hash,
    ]),
  ]);
}

export type DayFileOutcome =
  | { day: string; status: "written" | "confirmed"; entries: number }
  | { day: string; status: "differs"; entries: number };

const ENTITY = "journal_file";

/** Days in the look-back window, before `today`, that have entries but no written file entry. */
export async function journalDaysWithoutFile(db: DbExecutor, now: Date): Promise<string[]> {
  const today = saoPauloDay(now);
  const { rows } = await db.execute<{ day: string }>(sql`
    select to_char(d.day, 'YYYY-MM-DD') as day
      from (select distinct (${auditEvents.occurredAt} at time zone ${TIME_ZONE})::date as day
              from ${auditEvents}
             where ${auditEvents.occurredAt} >= ((${today}::date) - ${LOOKBACK_DAYS}::int)::timestamp at time zone ${TIME_ZONE}
               and ${auditEvents.occurredAt} < (${today}::date)::timestamp at time zone ${TIME_ZONE}) d
     where not exists (
       select 1 from ${auditEvents} done
        where done.entity_type = ${ENTITY} and done.entity_id = to_char(d.day, 'YYYY-MM-DD')
          and done.action = 'export' and done.result = 'ok')
     order by d.day`);
  return rows.map((r) => r.day);
}

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Writes one day's two files, or confirms identical files already there, and
 * journals the result. A file that differs from the journal is left as it is
 * and journalled as an error (`JOURNAL_FILE_DIFFERS`).
 */
export async function writeJournalDayFile(
  db: DbExecutor,
  storage: FileStorage,
  context: AuditContext,
  day: string,
): Promise<DayFileOutcome> {
  const entries = await journalDayEntries(db, day);
  const keys = journalFileKeys(day);
  const jsonl = bytes(journalJsonl(entries));
  const csv = bytes(journalFileCsv(entries));
  const dayRu = `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
  const summary = {
    entries: entries.length,
    first_seq: entries[0]?.seq ?? null,
    last_seq: entries.at(-1)?.seq ?? null,
    first_prev_hash: entries[0]?.prev_hash ?? null,
    last_hash: entries.at(-1)?.hash ?? null,
    files: [keys.jsonl, keys.csv],
  };

  const [storedJsonl, storedCsv] = await Promise.all([storage.get(keys.jsonl), storage.get(keys.csv)]);
  const jsonlMatches = storedJsonl !== null && sameBytes(gunzipSync(storedJsonl), jsonl);
  const csvMatches = storedCsv !== null && sameBytes(storedCsv, csv);
  if ((storedJsonl !== null && !jsonlMatches) || (storedCsv !== null && !csvMatches)) {
    console.error(
      JSON.stringify({
        level: "error",
        msg: "daily journal file differs from the journal",
        day,
        files: summary.files,
      }),
    );
    await recordAuditEvent(db, context, {
      section: "reports",
      action: "export",
      entityType: ENTITY,
      entityId: day,
      summaryRu: `Файл журнала за ${dayRu} уже есть в хранилище и отличается от журнала; он не перезаписан, нужна проверка`,
      diff: summary,
      result: "error",
      errorCode: "JOURNAL_FILE_DIFFERS",
    });
    return { day, status: "differs", entries: entries.length };
  }

  // The JSONL first: it is the copy that matters; a crash before the CSV is repaired next run.
  if (storedJsonl === null) await storage.put(keys.jsonl, gzipSync(jsonl), "application/gzip");
  if (storedCsv === null) await storage.put(keys.csv, csv, "text/csv; charset=utf-8");
  const status = storedJsonl === null || storedCsv === null ? "written" : "confirmed";
  await recordAuditEvent(db, context, {
    section: "reports",
    action: "export",
    entityType: ENTITY,
    entityId: day,
    summaryRu: `Файл журнала за ${dayRu} сохранён в хранилище: ${entries.length} ${entriesRu(entries.length)}`,
    diff: summary,
  });
  return { day, status, entries: entries.length };
}

function entriesRu(n: number): string {
  const last = n % 10;
  const lastTwo = n % 100;
  if (last === 1 && lastTwo !== 11) return "запись";
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return "записи";
  return "записей";
}

/** The nightly run: every day in the window that has entries and no file yet, oldest first. */
export async function writeMissingJournalFiles(
  db: DbExecutor,
  storage: FileStorage,
  context: AuditContext,
  now: Date = new Date(),
): Promise<DayFileOutcome[]> {
  const outcomes: DayFileOutcome[] = [];
  for (const day of await journalDaysWithoutFile(db, now)) {
    outcomes.push(await writeJournalDayFile(db, storage, context, day));
  }
  return outcomes;
}
