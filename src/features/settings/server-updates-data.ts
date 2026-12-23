/**
 * Settings → «Сервер и обновления» with the database (B-43b-2, docs/BACKEND.md §18):
 * what the worker copied from the updater agent (`updater_state`), the update
 * history (`update_runs`) and the owner's newest command (`updater_requests`).
 * Loaded on the server for the owner; null in the demo.
 */

export type UpdateStepId = "backup" | "pull" | "migrate" | "restart" | "health";
export type UpdateStepStatus = "pending" | "running" | "done" | "failed";

export interface LiveStep {
  step: UpdateStepId;
  status: UpdateStepStatus;
  seconds: number | null;
  /** What the agent said about the step (a failure's reason, a note); plain text. */
  detail: string | null;
}

export type LiveOutcome = "running" | "done" | "rolled_back" | "aborted" | "failed";

/** The agent's current or last install or rollback. */
export interface LiveRun {
  id: string;
  kind: "install" | "rollback";
  version: string | null;
  fromVersion: string | null;
  startedAt: string;
  endedAt: string | null;
  seconds: number | null;
  outcome: LiveOutcome;
  message: string | null;
  /** The database changed (true), did not (false), or the agent could not tell (null). */
  migrated: boolean | null;
  beforeMigrationAt: string | null;
  migrations: number | null;
  steps: LiveStep[];
}

export type HistoryOutcome = LiveOutcome | "scheduled" | "cancelled";

/** A row of «История обновлений». */
export interface LiveHistoryRow {
  id: string;
  kind: "install" | "rollback" | "reboot";
  version: string | null;
  fromVersion: string | null;
  startedAt: string;
  seconds: number | null;
  outcome: HistoryOutcome;
  migrated: boolean | null;
  beforeMigrationAt: string | null;
  /** Who asked, by name; null for SSH or the night job. */
  by: string | null;
  message: string | null;
}

export type UpdaterCommandName = "check" | "install" | "rollback" | "reboot";

/** The owner's newest command and what became of it. */
export interface LiveRequest {
  id: string;
  command: UpdaterCommandName;
  /** `{ version }` for install, `{ at }` for reboot. */
  version: string | null;
  at: string | null;
  requestedAt: string;
  /** When the worker sent it to the agent; null while it has not left. */
  sentAt: string | null;
  answeredAt: string | null;
  /** Not answered yet: the worker sends it within seconds. */
  waiting: boolean;
  ok: boolean | null;
  /** The agent's or the worker's code: BUSY, NOTHING, NO_ANSWER, EXPIRED… */
  errorCode: string | null;
  /** The agent's reason for a refusal; plain text. */
  message: string | null;
}

export interface LiveRelease {
  version: string;
  publishedAt: string | null;
  /** The release notes as written on the release page (Markdown, shown as plain lines). */
  notes: string;
  migrations: number;
  requiresReboot: boolean;
}

/**
 * Whether the panel can talk to the updater agent: `ok`, `not_set_up` (no agent
 * on this server, updates by hand), `unreachable`, `bad_answer`, or `never`
 * (the worker has not reached it yet).
 */
export type AgentLink = "ok" | "not_set_up" | "unreachable" | "bad_answer" | "never";

export interface ServerUpdatesLive {
  agent: AgentLink;
  /** When the worker last reached the agent. */
  syncedAt: string | null;
  /** The running container's version, else what deploy/.env names. */
  version: string | null;
  /** The version «Вернуть прошлую версию» goes back to; null when there is none. */
  previousVersion: string | null;
  /** The agent is installing, rolling back or restarting now. */
  busy: boolean;
  lastCheckAt: string | null;
  /** The newest release, when it is newer than the running one. */
  latest: LiveRelease | null;
  /** The release to install next: the latest, unless one in between changes the database. */
  next: string | null;
  run: LiveRun | null;
  reboot: { required: boolean; packages: string[]; scheduledFor: string | null };
  certificateUntil: string | null;
  containers: { service: string; state: string | null; health: string | null }[];
  request: LiveRequest | null;
  history: LiveHistoryRow[];
}
