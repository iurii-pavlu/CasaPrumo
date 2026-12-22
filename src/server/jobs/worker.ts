import { PgBoss } from "pg-boss";
import { createDb, type Database } from "@/db/client";
import { assertValidJobs, jobs as registeredJobs } from "./registry";
import { finalFailureAlert } from "./job-alerts";
import { type FinalFailureAlert, runJob } from "./runner";
import { JOB_DEFAULTS, JOBS_SCHEMA, JOBS_TIME_ZONE, type JobDefinition } from "./types";

export interface WorkerOptions {
  /** DATABASE_URL. */
  url: string;
  /** Defaults to every registered job. */
  jobs?: readonly JobDefinition[];
  onFinalFailure?: FinalFailureAlert;
  /** Create jobs from the cron schedules (default true). Tests turn it off. */
  schedule?: boolean;
  /** Seconds between polls for new jobs (default 2). */
  pollingIntervalSeconds?: number;
}

export interface RunningWorker {
  boss: PgBoss;
  db: Database;
  /** Stops taking jobs, waits for running ones (up to 30 s) and closes the connections. */
  stop(): Promise<void>;
}

/** The queue settings of a job: BACKEND §5 retries with exponential backoff. */
export function queueOptions(job: JobDefinition) {
  return {
    retryLimit: job.retryLimit ?? JOB_DEFAULTS.retryLimit,
    retryDelay: job.retryDelaySeconds ?? JOB_DEFAULTS.retryDelaySeconds,
    retryBackoff: true,
    retryDelayMax: JOB_DEFAULTS.retryDelayMaxSeconds,
    expireInSeconds: job.timeoutSeconds ?? JOB_DEFAULTS.timeoutSeconds,
  };
}

/**
 * What a pg-boss error says, for the log. pg-boss also emits plain objects (a lost connection
 * while the database restarts): they are named, since String() would log "[object Object]". An
 * object can carry its connection settings, so a database password never reaches the log.
 */
export function bossErrorText(error: unknown): string {
  let text = String(error);
  if (error instanceof Error) text = error.message;
  else if (typeof error === "object" && error !== null) {
    try {
      text = JSON.stringify(error);
    } catch {
      // A circular object keeps String()'s answer.
    }
  }
  return text
    .replace(/(postgres(?:ql)?:\/\/[^:/@\s]+:)[^@\s]+@/gi, "$1***@")
    .replace(/("password"\s*:\s*)"[^"]*"/gi, '$1"***"');
}

/**
 * Starts the background worker (BACKEND §1: one worker process next to the app). The pg-boss
 * tables must already exist: `npm run db:migrate` creates them, so the worker can run as the app
 * database role, which cannot create tables.
 */
export async function startWorker(options: WorkerOptions): Promise<RunningWorker> {
  const list = options.jobs ?? registeredJobs;
  assertValidJobs(list);

  const boss = new PgBoss({
    connectionString: options.url,
    schema: JOBS_SCHEMA,
    application_name: "casa-prumo-worker",
    max: 4,
    // Schema changes belong to `npm run db:migrate`, run by the table owner.
    migrate: false,
    createSchema: false,
    // Index rebuilds need the table owner; the app role only reads and writes rows.
    reindex: false,
    schedule: options.schedule ?? true,
    instanceName: "worker",
  });
  boss.on("error", (error) => {
    console.error(JSON.stringify({ level: "error", msg: "pg-boss error", error: bossErrorText(error) }));
  });
  boss.on("warning", (warning) => {
    console.warn(JSON.stringify({ level: "warn", msg: "pg-boss warning", warning: warning.message }));
  });

  const db = createDb(options.url, 4);
  const onFinalFailure =
    options.onFinalFailure ?? finalFailureAlert(db, (name) => list.find((job) => job.name === name));
  try {
    await boss.start({ attempts: 3 });

    for (const job of list) {
      const queue = queueOptions(job);
      if (await boss.getQueue(job.name)) await boss.updateQueue(job.name, queue);
      else await boss.createQueue(job.name, queue);

      if (job.schedule) await boss.schedule(job.name, job.schedule, {}, { tz: JOBS_TIME_ZONE });
      else await boss.unschedule(job.name);

      await boss.work(
        job.name,
        { batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds ?? 2 },
        async ([queued]) => runJob(db, job, queued, onFinalFailure),
      );
    }

    // A job removed from the registry stops being scheduled.
    if (options.schedule ?? true) {
      const names = new Set(list.map((job) => job.name));
      for (const stale of await boss.getSchedules()) {
        if (!names.has(stale.name)) await boss.unschedule(stale.name, stale.key);
      }
    }
  } catch (error) {
    await boss.stop({ graceful: false }).catch(() => {});
    await db.$client.end().catch(() => {});
    throw error;
  }

  return {
    boss,
    db,
    async stop() {
      await boss.stop({ graceful: true, timeout: 30_000 });
      await db.$client.end();
    },
  };
}
