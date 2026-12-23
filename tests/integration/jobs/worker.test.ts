import { randomBytes } from "node:crypto";
import { PgBoss } from "pg-boss";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobs } from "@/server/jobs/registry";
import type { FinalFailure } from "@/server/jobs/runner";
import { JOBS_SCHEMA, JOBS_TIME_ZONE, type JobDefinition } from "@/server/jobs/types";
import { type RunningWorker, startWorker } from "@/server/jobs/worker";
import { databaseUrl } from "../db/helpers";

/**
 * B-07: the worker on a real database. It runs as a login role in `casaprumo_app`, like on the
 * server, so a missing grant on the job tables fails here. Test queues get a random suffix and
 * are deleted at the end, with their `job_runs` rows.
 */
const ownerUrl = databaseUrl();
const owner = new pg.Pool({ connectionString: ownerUrl, max: 2 });
const suffix = randomBytes(4).toString("hex");
const appRole = `b07_test_${suffix}`;
const appPassword = randomBytes(12).toString("hex");
const appUrl = (() => {
  const url = new URL(ownerUrl);
  url.username = appRole;
  url.password = appPassword;
  return url.href;
})();

const queue = (name: string) => `test_${name}_${suffix}`;
const ranOk = queue("ok");
const failing = queue("failing");
const hanging = queue("hanging");
const finalFailures: FinalFailure[] = [];
let calls = 0;

const testJobs: JobDefinition[] = [
  { name: ranOk, description: "test: succeeds", async run() {} },
  {
    name: failing,
    description: "test: always fails",
    retryLimit: 2,
    retryDelaySeconds: 1,
    async run() {
      calls += 1;
      throw new Error(`failure ${calls}`);
    },
  },
  {
    name: hanging,
    description: "test: never finishes",
    retryLimit: 0,
    timeoutSeconds: 1,
    run: () => new Promise(() => {}),
  },
];

let worker: RunningWorker;

beforeAll(async () => {
  await owner.query(`create role ${appRole} login password '${appPassword}' in role casaprumo_app`);
  worker = await startWorker({
    url: appUrl,
    jobs: testJobs,
    schedule: false,
    pollingIntervalSeconds: 0.5,
    onFinalFailure: (failure) => void finalFailures.push(failure),
  });
});

afterAll(async () => {
  await worker?.stop();
  // Clean up as the owner: queues, their jobs and runs, then the role.
  const boss = new PgBoss({
    connectionString: ownerUrl,
    schema: JOBS_SCHEMA,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  await boss.start();
  for (const job of testJobs) await boss.deleteQueue(job.name);
  await boss.stop({ graceful: false });
  await owner.query("delete from job_runs where job = any($1)", [testJobs.map((job) => job.name)]);
  await owner.query(`drop role ${appRole}`);
  await owner.end();
});

type Run = { attempt: number; status: string; error: string | null; boss_job_id: string; finished: boolean };

async function runsOf(job: string): Promise<Run[]> {
  const { rows } = await owner.query<Run>(
    `select attempt, status::text as status, error, boss_job_id, finished_at is not null as finished
       from job_runs where job = $1 order by attempt`,
    [job],
  );
  return rows;
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, seconds = 25): Promise<T> {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > until) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe("job tables (npm run db:migrate)", () => {
  it(`are in their own schema "${JOBS_SCHEMA}", not in public`, async () => {
    const { rows } = await owner.query(
      "select table_schema from information_schema.tables where table_name = 'job' and table_schema in ($1, 'public')",
      [JOBS_SCHEMA],
    );
    expect(rows.map((row) => row.table_schema)).toEqual([JOBS_SCHEMA]);
  });

  it("can be read and written by the app role but not changed", async () => {
    const { rows } = await owner.query(
      `select has_table_privilege('casaprumo_app', $1, 'select, insert, update, delete') as dml,
              has_schema_privilege('casaprumo_app', $2, 'create') as ddl`,
      [`${JOBS_SCHEMA}.job`, JOBS_SCHEMA],
    );
    expect(rows[0]).toEqual({ dml: true, ddl: false });
  });
});

describe("worker (B-07)", () => {
  it("runs a job and logs the run in job_runs", { timeout: 30_000 }, async () => {
    const id = await worker.boss.send(ranOk, { note: "hello" });
    const runs = await waitFor(
      () => runsOf(ranOk),
      (rows) => rows[0]?.status === "ok",
    );
    expect(runs).toEqual([{ attempt: 1, status: "ok", error: null, boss_job_id: id, finished: true }]);
  });

  it(
    "retries a failing job with backoff, logs every attempt and alerts once at the end",
    { timeout: 40_000 },
    async () => {
      const id = await worker.boss.send(failing, {});
      const runs = await waitFor(
        () => runsOf(failing),
        (rows) => rows.length === 3 && rows.every((row) => row.finished),
      );
      expect(runs).toEqual(
        [1, 2, 3].map((attempt) => ({
          attempt,
          status: "failed",
          error: `failure ${attempt}`,
          boss_job_id: id,
          finished: true,
        })),
      );
      await waitFor(
        async () => finalFailures.length,
        (n) => n > 0,
        5,
      );
      expect(finalFailures).toEqual([{ job: failing, bossJobId: id, attempts: 3, error: "failure 3" }]);
      // The run is logged and the alert sent inside the handler, before it throws; pg-boss marks
      // the job failed only after the handler returns, so the state can still read "active" here
      // for a moment (seen once in CI on 23/12/2026). Wait for pg-boss's own step, not a guess.
      const job = await waitFor(
        () => worker.boss.getJobById(failing, id!),
        (found) => found?.state === "failed",
      );
      expect(job?.state).toBe("failed");
      expect(job?.retryBackoff).toBe(true);
    },
  );

  it("stops a run at its timeout and logs it as failed", { timeout: 30_000 }, async () => {
    const id = await worker.boss.send(hanging, {});
    const runs = await waitFor(
      () => runsOf(hanging),
      (rows) => rows[0]?.finished === true,
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ attempt: 1, status: "failed", boss_job_id: id, finished: true });
    expect(runs[0].error).toMatch(/timeout/);
  });
});

describe("schedules", () => {
  it("run in America/Sao_Paulo: 07:00 there is 10:00 UTC", () => {
    const [next] = worker.boss.previewSchedule("0 7 * * *", {
      tz: JOBS_TIME_ZONE,
      from: new Date("2026-12-15T12:00:00Z"),
      count: 1,
    });
    expect(next.toISOString()).toBe("2026-12-16T10:00:00.000Z");
  });

  it("are stored for every scheduled job when the worker starts", { timeout: 30_000 }, async () => {
    const scheduled = await startWorker({ url: appUrl, pollingIntervalSeconds: 0.5 });
    try {
      for (const job of jobs.filter((each) => each.schedule)) {
        const stored = await scheduled.boss.getSchedule(job.name);
        expect(stored).toMatchObject({ name: job.name, cron: job.schedule, timezone: JOBS_TIME_ZONE });
      }
    } finally {
      await scheduled.stop();
    }
  });
});
