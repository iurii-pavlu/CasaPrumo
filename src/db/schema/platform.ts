/**
 * Platform tables (docs/BACKEND.md §2, §8.1, §9): settings, files, the activity
 * journal, job runs and backup runs. B-03 (journal service), B-07 (jobs) and
 * B-36 (backups) write to them without a migration of their own.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  inet,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant } from "./columns";
import {
  auditActorType,
  auditChannel,
  auditResult,
  auditSection,
  backupKind,
  runStatus,
  userRole,
} from "./enums";
import { users } from "./people";

/**
 * Configuration over code (BACKEND §1): thresholds, prices, schedules, feature
 * flags. A change is a new row with the next `version`; the value in force is
 * the highest version whose `effective_from` has passed.
 */
export const settings = pgTable(
  "settings",
  {
    id: id(),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    version: integer("version").notNull().default(1),
    effectiveFrom: instant("effective_from").notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("settings_key_version_key").on(t.key, t.version),
    index("settings_key_effective_idx").on(t.key, t.effectiveFrom),
    check("settings_version_positive", sql`${t.version} > 0`),
  ],
);

/** Files in the private bucket (BACKEND §10): photos, receipts, PDFs, journal files. */
export const files = pgTable(
  "files",
  {
    id: id(),
    s3Key: text("s3_key").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    /** What the file belongs to, e.g. `job` + its id. */
    entityType: text("entity_type"),
    entityId: uuid("entity_id"),
    exifStripped: boolean("exif_stripped").notNull().default(false),
    /** A job's photo (B-21b): `before` or `after` the work; null for every other file. */
    kind: text("kind"),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    deletedAt: instant("deleted_at"),
  },
  (t) => [
    uniqueIndex("files_s3_key_key").on(t.s3Key),
    index("files_entity_idx").on(t.entityType, t.entityId),
    // 15 MB upload limit (BACKEND §10); generated files (PDFs, journal) stay well under 1 GB.
    check("files_size_range", sql`${t.sizeBytes} >= 0 and ${t.sizeBytes} < 1073741824`),
    check(
      "files_job_photo_kind",
      sql`${t.kind} is null or (${t.entityType} = 'job' and ${t.kind} in ('before', 'after'))`,
    ),
  ],
);

/**
 * Activity journal (BACKEND §8.1), append-only. The app's database role may
 * only INSERT and SELECT here, and a trigger refuses UPDATE, DELETE and
 * TRUNCATE for every role (migration 0001). `seq` orders the hash chain:
 * `hash = sha256(prev_hash + row)`, computed by the journal service (B-03).
 */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    occurredAt: instant("occurred_at").notNull().defaultNow(),
    /** Wall-clock time in São Paulo, derived by the database from `occurred_at`. */
    localTime: timestamp("local_time").generatedAlwaysAs(sql`(occurred_at at time zone 'America/Sao_Paulo')`),
    actorType: auditActorType("actor_type").notNull(),
    /** No foreign key: the journal outlives an LGPD erasure of the person. */
    actorId: uuid("actor_id"),
    actorRole: userRole("actor_role"),
    section: auditSection("section").notNull(),
    entityType: text("entity_type"),
    /** Text, not uuid: some entities are keyed otherwise (a setting key, an order number). */
    entityId: text("entity_id"),
    /** create, update, delete, login, login_failed, export, send_prepared, approve… (§8.1). */
    action: text("action").notNull(),
    channel: auditChannel("channel").notNull(),
    /** One readable sentence; phones and CPF/CNPJ partly masked. */
    summaryRu: text("summary_ru").notNull(),
    /** Before/after, sensitive fields masked; never passwords, tokens, keys or card data. */
    diff: jsonb("diff"),
    requestId: text("request_id"),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    result: auditResult("result").notNull().default("ok"),
    errorCode: text("error_code"),
    /** sha256 hex of the previous row; null only for the first row. */
    prevHash: text("prev_hash"),
    hash: text("hash").notNull(),
  },
  (t) => [
    uniqueIndex("audit_events_seq_key").on(t.seq),
    uniqueIndex("audit_events_hash_key").on(t.hash),
    // One chain: a single first row (prev_hash null) and no two rows after the same one.
    unique("audit_events_prev_hash_key").on(t.prevHash).nullsNotDistinct(),
    index("audit_events_occurred_idx").on(t.occurredAt),
    index("audit_events_actor_idx").on(t.actorId, t.occurredAt),
    index("audit_events_entity_idx").on(t.entityType, t.entityId),
    check("audit_events_hash_format", sql`${t.hash} ~ '^[0-9a-f]{64}$'`),
    check("audit_events_prev_hash_format", sql`${t.prevHash} is null or ${t.prevHash} ~ '^[0-9a-f]{64}$'`),
    check("audit_events_error_code", sql`(${t.result} = 'error') = (${t.errorCode} is not null)`),
  ],
);

/** One row per background job run (BACKEND §5, B-07). */
export const jobRuns = pgTable(
  "job_runs",
  {
    id: id(),
    job: text("job").notNull(),
    /** pg-boss job id, to find the queue entry. */
    bossJobId: text("boss_job_id"),
    attempt: integer("attempt").notNull().default(1),
    startedAt: instant("started_at").notNull().defaultNow(),
    finishedAt: instant("finished_at"),
    status: runStatus("status").notNull().default("running"),
    error: text("error"),
  },
  (t) => [
    index("job_runs_job_started_idx").on(t.job, t.startedAt),
    check("job_runs_attempt_positive", sql`${t.attempt} > 0`),
    check("job_runs_finished", sql`(${t.status} = 'running') = (${t.finishedAt} is null)`),
  ],
);

/** Backups, verification and restore tests (BACKEND §9, B-36). */
export const backupRuns = pgTable(
  "backup_runs",
  {
    id: id(),
    kind: backupKind("kind").notNull(),
    startedAt: instant("started_at").notNull().defaultNow(),
    finishedAt: instant("finished_at"),
    status: runStatus("status").notNull().default("running"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    /** Where the copy is, without credentials (e.g. `offsite:casa-prumo-backups/2026/12/15`). */
    location: text("location"),
    /** sha256 hex of the copy. */
    checksum: text("checksum"),
    error: text("error"),
  },
  (t) => [
    index("backup_runs_kind_started_idx").on(t.kind, t.startedAt),
    check("backup_runs_finished", sql`(${t.status} = 'running') = (${t.finishedAt} is null)`),
    check("backup_runs_size", sql`${t.sizeBytes} is null or ${t.sizeBytes} >= 0`),
  ],
);
