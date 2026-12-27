/**
 * The owner hears about a background job that stopped working (S6 of the money-path review,
 * BACKEND §5): one message when a job fails its last retry (`finalFailureAlert`, the worker's
 * hook), and `jobs_missed_check` (every 15 minutes) for a scheduled run that did not happen, a
 * run cut off mid-way (left `running`) and a last failure whose message was not queued. No repeat
 * for the same problem: a job is named again only after it went well once since its last message,
 * and never within 6 hours of it. The backup jobs tell the owner of their own failures, so the
 * worker adds no second message for them (`ownFailureAlert`).
 *
 * The event is `jobProblem` (fixed, owner only, not urgent: it waits for the end of the quiet
 * hours), except the backup jobs, whose problems go as `backupFailed`, the rule the owner already
 * has for backups (urgent by default). The text names the job and when; never its error, which
 * stays in `job_runs` and the worker's log.
 *
 * The check runs inside the worker, so it cannot tell that the worker itself is down: the outside
 * uptime monitor asks `/api/health?jobs=1` for that (`checkJobsHealth`, RUNBOOK_INSTALL step 34).
 */
import { and, desc, eq, gt, inArray, max, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { queueNotification } from "@/server/notifications/outbox";
import type { ServerEvent } from "@/server/notifications/rules";
import { parseCron, previousRun } from "./cron";
import { type FinalFailureAlert, logFinalFailure } from "./runner";
import { JOB_DEFAULTS, JOBS_SCHEMA, JOBS_TIME_ZONE, type JobDefinition } from "./types";

export const JOB_ALERTS = {
  /** No second message about the same job within this many hours. */
  repeatHours: 6,
  /** A scheduled run counts as missed when it has not started this long after it was due. */
  graceMinutes: 10,
  /** A schedule of more than once an hour is missed only when this long of its runs did not start. */
  frequentWindowMinutes: 15,
} as const;

/** The backup jobs report through the owner's backup rule. */
export const eventOf = (job: string): ServerEvent =>
  job.startsWith("backup_") || job === "restore_test" ? "backupFailed" : "jobProblem";

export type JobProblem =
  | { kind: "failed"; job: string; attempts: number }
  | { kind: "cutoff"; job: string; startedAt: Date }
  | { kind: "missed"; job: string; dueAt: Date };

const clock = (at: Date) =>
  new Intl.DateTimeFormat("pt-BR", {
    timeZone: JOBS_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);

/** The message, in both languages: which jobs and since when, nothing else. */
export function jobProblemTexts(problems: readonly JobProblem[]): Record<"ru" | "pt-BR", string> {
  const failed = problems.filter((p) => p.kind === "failed");
  const cutoff = problems.filter((p) => p.kind === "cutoff");
  const missed = problems.filter((p) => p.kind === "missed");
  const ru: string[] = [];
  const pt: string[] = [];
  if (failed.length > 0) {
    const list = failed.map((p) => `${p.job} (попыток: ${p.attempts})`).join(", ");
    const lista = failed.map((p) => `${p.job} (tentativas: ${p.attempts})`).join(", ");
    ru.push(`не выполнилась после всех попыток: ${list}`);
    pt.push(`falhou depois de todas as tentativas: ${lista}`);
  }
  if (cutoff.length > 0) {
    const list = cutoff.map((p) => `${p.job} (начата ${clock(p.startedAt)})`).join(", ");
    const lista = cutoff.map((p) => `${p.job} (iniciada ${clock(p.startedAt)})`).join(", ");
    ru.push(`прервалась и не завершилась: ${list}`);
    pt.push(`foi interrompida e não terminou: ${lista}`);
  }
  if (missed.length > 0) {
    const list = missed.map((p) => `${p.job} (ожидался ${clock(p.dueAt)})`).join(", ");
    const lista = missed.map((p) => `${p.job} (previsto ${clock(p.dueAt)})`).join(", ");
    ru.push(`не запустилась в срок: ${list}`);
    pt.push(`não rodou no horário: ${lista}`);
  }
  return {
    ru: `Casa Prumo: фоновая задача ${ru.join("; ")}. Причина записана в журнале задач сервера; задача попробует снова по своему расписанию. Если повторится, проверьте Настройки → Сервер.`,
    "pt-BR": `Casa Prumo: tarefa em segundo plano ${pt.join("; ")}. O motivo fica no registro de tarefas do servidor; ela tenta de novo no próximo horário. Se repetir, veja Configurações → Servidor.`,
  };
}

/** The jobs of `names` the owner was not told about since they last went well (nor in 6 hours). */
async function notYetTold(tx: DbExecutor, names: readonly string[], now: Date): Promise<Set<string>> {
  const fresh = new Set<string>();
  const since = new Date(now.getTime() - JOB_ALERTS.repeatHours * 3_600_000);
  for (const job of names) {
    const [ok] = await tx
      .select({ at: max(schema.jobRuns.finishedAt) })
      .from(schema.jobRuns)
      .where(and(eq(schema.jobRuns.job, job), eq(schema.jobRuns.status, "ok")));
    const lastOk = ok?.at ?? null;
    const floor = lastOk && lastOk < since ? lastOk : since;
    const [told] = await tx
      .select({ id: schema.notificationOutbox.id })
      .from(schema.notificationOutbox)
      .where(
        and(
          inArray(schema.notificationOutbox.eventType, ["jobProblem", "backupFailed"]),
          eq(schema.notificationOutbox.entityType, "job"),
          sql`(',' || ${schema.notificationOutbox.entityId} || ',') like ${`%,${job},%`}`,
          gt(schema.notificationOutbox.createdAt, lastOk === null ? new Date(0) : floor),
        ),
      )
      .limit(1);
    if (!told) fresh.add(job);
  }
  return fresh;
}

/**
 * Queues one message per event for the problems the owner has not heard about yet (the backup
 * jobs' under `backupFailed`, the rest under `jobProblem`). Returns the jobs named.
 */
export async function alertJobProblems(
  db: Database | DbExecutor,
  problems: readonly JobProblem[],
  now: Date = new Date(),
): Promise<string[]> {
  if (problems.length === 0) return [];
  const told = await db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    const fresh = await notYetTold(
      tx,
      problems.map((p) => p.job),
      now,
    );
    const named: string[] = [];
    for (const event of ["jobProblem", "backupFailed"] as const) {
      const group = problems.filter((p) => eventOf(p.job) === event && fresh.has(p.job));
      if (group.length === 0) continue;
      const jobs = [...new Set(group.map((p) => p.job))].sort();
      await queueNotification(
        tx,
        { event, entityType: "job", entityId: jobs.join(","), texts: jobProblemTexts(group) },
        now,
      );
      named.push(...jobs);
    }
    return named;
  });
  return told;
}

/**
 * The worker's hook for a last failed attempt: the log line, then the owner's message, unless the
 * job tells the owner itself (`ownFailureAlert`: the backup jobs), so one failure is one message.
 */
export function finalFailureAlert(
  db: Database | DbExecutor,
  jobOf: (name: string) => JobDefinition | undefined,
): FinalFailureAlert {
  return async (failure) => {
    logFinalFailure(failure);
    if (jobOf(failure.job)?.ownFailureAlert) return;
    await alertJobProblems(db, [{ kind: "failed", job: failure.job, attempts: failure.attempts }]);
  };
}

/** When pg-boss first got each job's schedule (`pgboss.schedule.created_on`). */
export async function scheduledSince(db: DbExecutor, names: readonly string[]): Promise<Map<string, Date>> {
  if (names.length === 0) return new Map();
  const { rows } = await db.execute<{ name: string; created_on: Date | string }>(
    sql`select name, min(created_on) as created_on from ${sql.raw(JOBS_SCHEMA)}.schedule
         where name in (${sql.join(
           names.map((n) => sql`${n}`),
           sql`, `,
         )}) group by name`,
  );
  return new Map(rows.map((r) => [r.name, new Date(r.created_on)]));
}

/**
 * Where the missed window of a schedule starts, for its last due time `due`. A schedule that runs
 * more than once an hour counts as missed only when its runs of at least the last 15 minutes, two
 * at the least, did not start: pg-boss skips a due time it was not running for (a restart, an
 * update), and the next run comes soon. A schedule of once an hour or less is missed at once.
 */
function missedWindowStart(schedule: string, due: Date): Date | null {
  if (parseCron(schedule).minutes.length <= 1) return due;
  let oldest = due;
  let runs = 1;
  while (runs < 2 || due.getTime() - oldest.getTime() < JOB_ALERTS.frequentWindowMinutes * 60_000) {
    const earlier = previousRun(schedule, new Date(oldest.getTime() - 60_000), JOBS_TIME_ZONE);
    if (!earlier) return null;
    oldest = earlier;
    runs += 1;
  }
  return oldest;
}

/**
 * What `jobs_missed_check` finds, for each job of `list` by its newest `job_runs` row:
 * - `cutoff`: the row is still `running` long after the job's time limit (the worker was killed,
 *   the server restarted mid-run): nobody wrote its end and no failure was told;
 * - `failed`: the row failed on its last attempt (the worker's message may not have been queued;
 *   repeats are dropped later by `notYetTold`), except jobs that tell the owner themselves;
 * - `missed`: a scheduled run due at least 10 minutes ago never started (for a schedule of more
 *   than once an hour, all of its last 15 minutes), unless pg-boss got the schedule only later (a
 *   new job, a fresh install), a run is still going within its time limit, or another job already
 *   watches this one (`ownMissedAlert`).
 */
export async function findMissedRuns(
  db: DbExecutor,
  list: readonly JobDefinition[],
  now: Date = new Date(),
  schedules: (db: DbExecutor, names: readonly string[]) => Promise<Map<string, Date>> = scheduledSince,
): Promise<JobProblem[]> {
  if (list.length === 0) return [];
  const scheduled = list.filter((j) => j.schedule);
  const since = await schedules(
    db,
    scheduled.map((j) => j.name),
  );
  const before = new Date(now.getTime() - JOB_ALERTS.graceMinutes * 60_000);
  const problems: JobProblem[] = [];
  for (const job of list) {
    const [last] = await db
      .select({
        startedAt: schema.jobRuns.startedAt,
        status: schema.jobRuns.status,
        attempt: schema.jobRuns.attempt,
      })
      .from(schema.jobRuns)
      .where(eq(schema.jobRuns.job, job.name))
      .orderBy(desc(schema.jobRuns.startedAt))
      .limit(1);
    const retryLimit = job.retryLimit ?? JOB_DEFAULTS.retryLimit;
    if (last?.status === "running") {
      const limit = (job.timeoutSeconds ?? JOB_DEFAULTS.timeoutSeconds) * 1000;
      // A retry may still come for an attempt that was not the last one.
      const retry = last.attempt > retryLimit ? 0 : JOB_DEFAULTS.retryDelayMaxSeconds * 1000;
      const stale = last.startedAt.getTime() + limit + retry + JOB_ALERTS.graceMinutes * 60_000;
      if (now.getTime() > stale) problems.push({ kind: "cutoff", job: job.name, startedAt: last.startedAt });
      // Still going within its limit: not missed (a first full offsite copy takes hours).
      continue;
    }
    if (last?.status === "failed" && last.attempt > retryLimit && !job.ownFailureAlert)
      problems.push({ kind: "failed", job: job.name, attempts: last.attempt });
    if (!job.schedule || job.ownMissedAlert) continue;
    const from = since.get(job.name);
    const due = previousRun(job.schedule, before, JOBS_TIME_ZONE);
    const start = due && missedWindowStart(job.schedule, due);
    if (!from || !start || start < from) continue;
    if (last && last.startedAt.getTime() >= start.getTime() - 60_000) continue;
    problems.push({ kind: "missed", job: job.name, dueAt: start });
  }
  return problems;
}

/** BACKEND §5 `jobs_missed_check`: every 15 minutes, the runs that did not happen. */
export function jobsMissedCheck(list: () => readonly JobDefinition[]): JobDefinition {
  return {
    name: "jobs_missed_check",
    description: "Tells the owner once when a scheduled job did not run when it was due",
    schedule: "*/15 * * * *",
    // The next quarter's run is the retry.
    retryLimit: 0,
    timeoutSeconds: 120,
    async run({ db }) {
      const missed = await findMissedRuns(db, list());
      const named = await alertJobProblems(db, missed);
      if (missed.length > 0)
        console.warn(
          JSON.stringify({
            level: "warn",
            msg: "scheduled runs missed",
            jobs: missed.map((m) => m.job),
            alerted: named,
          }),
        );
    },
  };
}
