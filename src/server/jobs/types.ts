import type { Database } from "@/db/client";

/** Every schedule runs on Brazil's business clock, whatever the server's time zone (BACKEND §1, §5). */
export const JOBS_TIME_ZONE = "America/Sao_Paulo";

/**
 * pg-boss keeps its queue tables in this PostgreSQL schema, apart from the app tables in `public`.
 * `npm run db:migrate` creates and upgrades it (scripts/migrate.mts uses the same name).
 */
export const JOBS_SCHEMA = "pgboss";

/** BACKEND §5: every job retries 3 times with exponential backoff. */
export const JOB_DEFAULTS = {
  retryLimit: 3,
  /** First retry after this many seconds, then about twice as long each time (with jitter). */
  retryDelaySeconds: 60,
  /** No retry waits longer than this. */
  retryDelayMaxSeconds: 3600,
  /** A run that takes longer is stopped and counts as a failed attempt. */
  timeoutSeconds: 900,
} as const;

/** What a job's `run` gets. */
export interface JobContext {
  db: Database;
  /** The payload the job was sent with; `{}` for scheduled runs. */
  data: Record<string, unknown>;
  /** 1 for the first try, 2 for the first retry, and so on. */
  attempt: number;
  /** Aborted when the run reaches its timeout or the worker stops. */
  signal: AbortSignal;
}

/**
 * One background job. Jobs must be idempotent (BACKEND §5): a retry, or a run that the worker
 * restarted, may repeat work that already partly happened.
 */
export interface JobDefinition {
  /** Queue name, snake_case, as in BACKEND §5 (e.g. `followup_dispatch`). */
  name: string;
  /** One line for the logs and the docs. */
  description: string;
  /** Cron expression (5 fields) in America/Sao_Paulo; leave out for jobs that are only sent. */
  schedule?: string;
  retryLimit?: number;
  retryDelaySeconds?: number;
  timeoutSeconds?: number;
  /**
   * The job tells the owner itself when a run fails (the backup jobs): the worker adds no second
   * message (S6). A run cut off mid-way is still told by `jobs_missed_check`.
   */
  ownFailureAlert?: boolean;
  /** Another job already tells the owner when this one did not run (`backup_overdue_check`). */
  ownMissedAlert?: boolean;
  run(context: JobContext): Promise<void>;
}
