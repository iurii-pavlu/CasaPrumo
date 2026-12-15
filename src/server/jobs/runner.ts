import { eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { jobRuns } from "@/db/schema";
import { JOB_DEFAULTS, type JobDefinition } from "./types";

/** The part of a pg-boss job the runner needs. */
export interface QueuedJob {
  id: string;
  data: unknown;
  /** How many times pg-boss retried this job before this attempt. */
  retryCount: number;
  signal: AbortSignal;
}

/** A job failed and has no retries left. */
export interface FinalFailure {
  job: string;
  bossJobId: string;
  attempts: number;
  error: string;
}

/** Called once when a job fails for the last time; BACKEND §5 sends it to the owner on Telegram. */
export type FinalFailureAlert = (failure: FinalFailure) => Promise<void> | void;

/**
 * Until the Telegram adapter exists (B-30, B-31) the alert goes to the worker's log.
 * TODO(B-31): send it to the owner through the Telegram adapter.
 */
export const logFinalFailure: FinalFailureAlert = (failure) => {
  console.error(JSON.stringify({ level: "error", msg: "job failed with no retries left", ...failure }));
};

/** Stored error text: the message only (no stack), cut to a readable length. */
const MAX_ERROR_LENGTH = 1000;

export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message || error.name : String(error);
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…` : text;
}

/**
 * Runs one attempt of `job` and logs it in `job_runs`: a `running` row first, then `ok` or
 * `failed` with the error. A failure is thrown again so pg-boss schedules the retry; after the
 * last attempt `onFinalFailure` is called. A run that hits its timeout counts as failed.
 */
export async function runJob(
  db: Database,
  job: JobDefinition,
  queued: QueuedJob,
  onFinalFailure: FinalFailureAlert = logFinalFailure,
): Promise<void> {
  const attempt = queued.retryCount + 1;
  const [run] = await db
    .insert(jobRuns)
    .values({ job: job.name, bossJobId: queued.id, attempt })
    .returning({ id: jobRuns.id });

  try {
    const data = typeof queued.data === "object" && queued.data !== null ? { ...queued.data } : {};
    await untilAborted(job.run({ db, data, attempt, signal: queued.signal }), queued.signal);
    await db.update(jobRuns).set({ status: "ok", finishedAt: new Date() }).where(eq(jobRuns.id, run.id));
  } catch (error) {
    const message = errorText(error);
    await db
      .update(jobRuns)
      .set({ status: "failed", finishedAt: new Date(), error: message })
      .where(eq(jobRuns.id, run.id));
    const retryLimit = job.retryLimit ?? JOB_DEFAULTS.retryLimit;
    if (attempt > retryLimit) {
      try {
        await onFinalFailure({ job: job.name, bossJobId: queued.id, attempts: attempt, error: message });
      } catch (alertError) {
        console.error(
          JSON.stringify({
            level: "error",
            msg: "final-failure alert failed",
            job: job.name,
            error: errorText(alertError),
          }),
        );
      }
    }
    throw error;
  }
}

/** Settles with `work`, or rejects as soon as `signal` aborts (timeout or worker stop). */
function untilAborted(work: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted)
    return Promise.reject(new Error("Run stopped before it started (timeout or worker stop)"));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error("Run stopped: it reached its timeout or the worker stopped"));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
