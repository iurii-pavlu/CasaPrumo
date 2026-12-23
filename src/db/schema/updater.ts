/**
 * Updates from the panel (docs/BACKEND.md §18, B-43b). The panel never talks to
 * the updater agent on the host (deploy/updater, B-43a) itself: the owner's
 * command is a row in `updater_requests`, which the worker (the only one with
 * the agent's socket) sends on within seconds and answers in the same row.
 * The worker also copies what the agent reports every minute into
 * `updater_state` (one row) and every finished install, rollback or reboot into
 * `update_runs`, the «История обновлений». Row-level security: the owner reads
 * all three and adds requests in their own name; only the worker writes the rest.
 */
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, smallint, text, uuid } from "drizzle-orm/pg-core";
import { id, instant } from "./columns";
import { users } from "./people";

export const updaterRequests = pgTable(
  "updater_requests",
  {
    id: id(),
    /** `check`, `install`, `rollback` or `reboot`. */
    command: text("command").notNull(),
    /** `{ version }` for install, `{ at }` for reboot (`now` or an ISO time with offset). */
    args: jsonb("args").notNull().default({}),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    requestedAt: instant("requested_at").notNull().defaultNow(),
    /** When the worker sent it to the agent. */
    sentAt: instant("sent_at"),
    /** When the agent answered (or the worker gave up). */
    answeredAt: instant("answered_at"),
    ok: boolean("ok"),
    /** The agent's error code (`BUSY`, `INVALID`…) or the worker's (`AGENT_UNREACHABLE`, `NOT_SET_UP`). */
    errorCode: text("error_code"),
    /** What the agent answered: for install and rollback the run id, for check the release. */
    result: jsonb("result"),
  },
  (t) => [
    check("updater_requests_command", sql`${t.command} in ('check', 'install', 'rollback', 'reboot')`),
    index("updater_requests_waiting")
      .on(t.requestedAt)
      .where(sql`${t.answeredAt} is null`),
  ],
);

export const updateRuns = pgTable(
  "update_runs",
  {
    /** The agent's id of the run. */
    runId: text("run_id").primaryKey(),
    /** `install`, `rollback` or `reboot`. */
    kind: text("kind").notNull(),
    /** Install: the new version; rollback: the version returned to; reboot: null. */
    version: text("version"),
    fromVersion: text("from_version"),
    /** Who asked, when the panel did (the agent knows the e-mail; null for SSH or an unknown e-mail). */
    requestedBy: uuid("requested_by").references(() => users.id),
    startedAt: instant("started_at").notNull(),
    endedAt: instant("ended_at"),
    seconds: integer("seconds"),
    /** `done`, `rolled_back`, `aborted`, `failed`, `scheduled` or `cancelled` (a reboot). */
    outcome: text("outcome").notNull(),
    message: text("message"),
    /**
     * Whether the run changed the database (the agent reads it from the database itself): true, false,
     * or null when it could not tell. After a rollback, true means the previous version runs on the new schema.
     */
    migrated: boolean("migrated"),
    /** Just before the migrations started: the moment to restore to, if the owner decides to. */
    beforeMigrationAt: instant("before_migration_at"),
    requiresReboot: boolean("requires_reboot").notNull().default(false),
    /** The agent's steps: `[{ step, status, seconds, detail }]`. */
    steps: jsonb("steps").notNull().default([]),
  },
  (t) => [
    check("update_runs_kind", sql`${t.kind} in ('install', 'rollback', 'reboot')`),
    check(
      "update_runs_outcome",
      sql`${t.outcome} in ('done', 'rolled_back', 'aborted', 'failed', 'scheduled', 'cancelled')`,
    ),
    index("update_runs_started").on(t.startedAt),
  ],
);

export const updaterState = pgTable(
  "updater_state",
  {
    /** Always 1: one row. */
    id: smallint("id").primaryKey().default(1),
    /** The agent's `health`: version, containers, certificate, reboot flag. */
    health: jsonb("health"),
    /** The agent's current or last run (`status.run`), step by step. */
    run: jsonb("run"),
    /** The version the agent can go back to; null when there is none. */
    previousVersion: text("previous_version"),
    /** The last `check`: the newest release and whether it is newer. */
    lastCheck: jsonb("last_check"),
    lastCheckAt: instant("last_check_at"),
    /** The newest version the owner was told about (Telegram), so it is said once. */
    announcedVersion: text("announced_version"),
    /** When the worker last reached the agent. */
    syncedAt: instant("synced_at"),
    /** Why the last attempt to reach the agent failed; null when it answered. */
    syncError: text("sync_error"),
  },
  (t) => [check("updater_state_one_row", sql`${t.id} = 1`)],
);
