import { drizzle } from "drizzle-orm/node-postgres";
import { asc, sql, TransactionRollbackError } from "drizzle-orm";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { DbExecutor } from "@/server/audit";
import { checkJobsHealth } from "@/server/health";
import {
  alertJobProblems,
  findMissedRuns,
  finalFailureAlert,
  scheduledSince,
} from "@/server/jobs/job-alerts";
import { jobs } from "@/server/jobs/registry";
import type { JobDefinition } from "@/server/jobs/types";
import { databaseUrl } from "../db/helpers";

// S6 on a real PostgreSQL: the owner hears once about a job that failed its last retry or
// missed its run, and the outside monitor can tell that the worker stopped.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

async function rolledBack(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await tx.execute(
        sql`insert into users (name, email, role, status) values ('Dono', 'dono@jobs.example', 'owner', 'active')`,
      );
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

const NOW = new Date("2026-12-22T12:00:00Z");
const hours = (h: number) => new Date(NOW.getTime() + h * 3_600_000);

const queued = async (tx: DbExecutor) =>
  tx
    .select({
      event: schema.notificationOutbox.eventType,
      entity: schema.notificationOutbox.entityId,
      urgent: schema.notificationOutbox.urgent,
      dueAt: schema.notificationOutbox.dueAt,
      texts: schema.notificationOutbox.texts,
    })
    .from(schema.notificationOutbox)
    .orderBy(asc(schema.notificationOutbox.createdAt));

const run = (tx: DbExecutor, job: string, status: "ok" | "failed", at: Date) =>
  tx.execute(
    sql`insert into job_runs (job, attempt, started_at, finished_at, status) values (${job}, 1, ${at}, ${at}, ${status})`,
  );

/** The outbox's `created_at` is the database clock: move the rows to the test's moment. */
const at = (tx: DbExecutor, when: Date) =>
  tx.execute(sql`update notification_outbox set created_at = ${when} where created_at > ${hours(-1000)}`);

describe("background job problems (S6)", () => {
  it("tells the owner once per problem, again only after the job went well and 6 hours passed", () =>
    rolledBack(async (tx) => {
      const failed = { kind: "failed" as const, job: "margin_recalc", attempts: 4 };
      expect(await alertJobProblems(tx, [failed], NOW)).toEqual(["margin_recalc"]);
      await at(tx, NOW);
      const [first] = await queued(tx);
      expect(first).toMatchObject({ event: "jobProblem", entity: "margin_recalc", urgent: false });
      expect((first!.texts as Record<string, string>).ru).toBe(
        "Casa Prumo: фоновая задача не выполнилась после всех попыток: margin_recalc (попыток: 4). Причина записана в журнале задач сервера; задача попробует снова по своему расписанию. Если повторится, проверьте Настройки → Сервер.",
      );
      expect(await alertJobProblems(tx, [failed], hours(1))).toEqual([]);
      // Still failing, never went well since: no repeat, also the next day.
      expect(await alertJobProblems(tx, [failed], hours(30))).toEqual([]);
      // It went well, then failed again within 6 hours of the message: no repeat.
      await run(tx, "margin_recalc", "ok", hours(2));
      expect(await alertJobProblems(tx, [failed], hours(3))).toEqual([]);
      // After 6 hours: told again.
      expect(await alertJobProblems(tx, [failed], hours(7))).toEqual(["margin_recalc"]);
      expect(await queued(tx)).toHaveLength(2);
    }));

  it("sends a backup job's problem under the owner's backup rule, urgent", () =>
    rolledBack(async (tx) => {
      const named = await alertJobProblems(
        tx,
        [
          { kind: "failed", job: "backup_nightly", attempts: 4 },
          { kind: "missed", job: "margin_recalc", dueAt: new Date("2026-12-22T05:30:00Z") },
        ],
        // 01:00 São Paulo, in the quiet hours.
        new Date("2026-12-22T04:00:00Z"),
      );
      expect(named.sort()).toEqual(["backup_nightly", "margin_recalc"]);
      const rows = await queued(tx);
      const backup = rows.find((r) => r.event === "backupFailed")!;
      const other = rows.find((r) => r.event === "jobProblem")!;
      expect(backup).toMatchObject({ entity: "backup_nightly", urgent: true });
      expect(backup.dueAt).toEqual(new Date("2026-12-22T04:00:00Z"));
      expect(other).toMatchObject({ entity: "margin_recalc", urgent: false });
      expect(other.dueAt.getTime()).toBeGreaterThan(new Date("2026-12-22T04:00:00Z").getTime());
      expect((other.texts as Record<string, string>)["pt-BR"]).toContain(
        "não rodou no horário: margin_recalc (previsto 22/12, 02:30)",
      );
    }));

  it("finds a scheduled run that never started, not one that did or was not scheduled yet", () =>
    rolledBack(async (tx) => {
      const list: JobDefinition[] = [
        { name: "nightly", description: "t", schedule: "30 2 * * *", async run() {} },
        { name: "quarterly", description: "t", schedule: "*/15 * * * *", async run() {} },
        { name: "fresh", description: "t", schedule: "30 2 * * *", async run() {} },
        { name: "sent_only", description: "t", async run() {} },
      ];
      const since = async () =>
        new Map([
          ["nightly", new Date("2026-12-01T00:00:00Z")],
          ["quarterly", new Date("2026-12-01T00:00:00Z")],
          // Scheduled at 07:00 today: its 02:30 run was before it existed.
          ["fresh", new Date("2026-12-22T10:00:00Z")],
        ]);
      await run(tx, "quarterly", "ok", new Date("2026-12-22T11:45:30Z"));
      // 09:00 São Paulo: the nightly 02:30 (05:30Z) never ran; the 08:45 quarter ran.
      expect(await findMissedRuns(tx, list, NOW, since)).toEqual([
        { kind: "missed", job: "nightly", dueAt: new Date("2026-12-22T05:30:00Z") },
      ]);
      // A failed attempt still means the run happened (the failure has its own message).
      await run(tx, "nightly", "failed", new Date("2026-12-22T05:30:20Z"));
      expect(await findMissedRuns(tx, list, NOW, since)).toEqual([]);
      // At 09:30 the 09:00 and 09:15 quarters (12:00Z, 12:15Z) both did not start.
      expect(await findMissedRuns(tx, list, new Date("2026-12-22T12:30:00Z"), since)).toEqual([
        { kind: "missed", job: "quarterly", dueAt: new Date("2026-12-22T12:00:00Z") },
      ]);
      // The real pg-boss table answers for the registry (whatever it holds now).
      const real = await scheduledSince(
        tx,
        jobs.map((j) => j.name),
      );
      expect(real).toBeInstanceOf(Map);
    }));

  it("waits for 15 minutes of runs before a frequent schedule counts as missed (the 04:15 restart)", () =>
    rolledBack(async (tx) => {
      const list: JobDefinition[] = [
        { name: "quarterly", description: "t", schedule: "*/15 * * * *", async run() {} },
        { name: "minutely", description: "t", schedule: "* * * * *", async run() {} },
      ];
      const since = async () =>
        new Map([
          ["quarterly", new Date("2026-12-01T00:00:00Z")],
          ["minutely", new Date("2026-12-01T00:00:00Z")],
        ]);
      // Ran at 04:00 São Paulo (07:00Z); the 04:15 run fell in the restart and pg-boss skipped it.
      await run(tx, "quarterly", "ok", new Date("2026-12-22T07:00:05Z"));
      await run(tx, "minutely", "ok", new Date("2026-12-22T07:14:00Z"));
      // 04:30: one quarter skipped and minutes not run since 04:14: no alarm yet.
      expect(await findMissedRuns(tx, list, new Date("2026-12-22T07:30:00Z"), since)).toEqual([]);
      // 04:45 with nothing since: the 04:15 and 04:30 quarters and 15 minutes of minutes did not start.
      expect(await findMissedRuns(tx, list, new Date("2026-12-22T07:45:00Z"), since)).toEqual([
        { kind: "missed", job: "quarterly", dueAt: new Date("2026-12-22T07:15:00Z") },
        { kind: "missed", job: "minutely", dueAt: new Date("2026-12-22T07:20:00Z") },
      ]);
    }));

  it("leaves a long run alone within its limit and reports it once it was cut off", () =>
    rolledBack(async (tx) => {
      const offsite: JobDefinition = {
        name: "offsite_like",
        description: "t",
        schedule: "*/5 * * * *",
        retryLimit: 0,
        timeoutSeconds: 3 * 3600,
        async run() {},
      };
      const since = async () => new Map([["offsite_like", new Date("2026-12-01T00:00:00Z")]]);
      // The first full copy started at 14:00Z and is still going.
      await tx.execute(
        sql`insert into job_runs (job, attempt, started_at, status) values ('offsite_like', 1, '2026-12-22T14:00:00Z', 'running')`,
      );
      expect(await findMissedRuns(tx, [offsite], new Date("2026-12-22T14:30:00Z"), since)).toEqual([]);
      expect(await findMissedRuns(tx, [offsite], new Date("2026-12-22T17:05:00Z"), since)).toEqual([]);
      // Past 3 h and 10 minutes with no end written: the worker was killed mid-run.
      expect(await findMissedRuns(tx, [offsite], new Date("2026-12-22T17:15:00Z"), since)).toEqual([
        { kind: "cutoff", job: "offsite_like", startedAt: new Date("2026-12-22T14:00:00Z") },
      ]);
      const named = await alertJobProblems(
        tx,
        await findMissedRuns(tx, [offsite], new Date("2026-12-22T17:15:00Z"), since),
        new Date("2026-12-22T17:15:00Z"),
      );
      expect(named).toEqual(["offsite_like"]);
      expect(((await queued(tx))[0]!.texts as Record<string, string>).ru).toContain(
        "прервалась и не завершилась: offsite_like (начата 22/12, 11:00)",
      );
    }));

  it("tells a last failure again when its message was not queued, never for a job that tells itself", () =>
    rolledBack(async (tx) => {
      const own: JobDefinition = {
        name: "tells_itself",
        description: "t",
        retryLimit: 0,
        ownFailureAlert: true,
        async run() {},
      };
      const plain: JobDefinition = { name: "plain_job", description: "t", retryLimit: 0, async run() {} };
      await run(tx, "tells_itself", "failed", new Date("2026-12-22T11:00:00Z"));
      await run(tx, "plain_job", "failed", new Date("2026-12-22T11:00:00Z"));
      const problems = await findMissedRuns(tx, [own, plain], NOW, async () => new Map());
      expect(problems).toEqual([{ kind: "failed", job: "plain_job", attempts: 1 }]);
      expect(await alertJobProblems(tx, problems, NOW)).toEqual(["plain_job"]);
      // The next quarter finds it again, already told: no second message.
      expect(await alertJobProblems(tx, problems, new Date(NOW.getTime() + 900_000))).toEqual([]);
      expect(await queued(tx)).toHaveLength(1);
    }));

  it("the worker's last-failure hook logs and queues the owner's message", () =>
    rolledBack(async (tx) => {
      const log = (await import("vitest")).vi.spyOn(console, "error").mockImplementation(() => {});
      await finalFailureAlert(
        tx,
        () => undefined,
      )({
        job: "pix_reconcile",
        bossJobId: "x",
        attempts: 4,
        error: "bank down",
      });
      log.mockRestore();
      const rows = await queued(tx);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ event: "jobProblem", entity: "pix_reconcile" });
      expect(JSON.stringify(rows[0]!.texts)).not.toContain("bank down");
      // A job that tells the owner itself gets no second message from the hook.
      await finalFailureAlert(tx, () => ({
        name: "backup_verify",
        description: "t",
        ownFailureAlert: true,
        async run() {},
      }))({ job: "backup_verify", bossJobId: "y", attempts: 1, error: "x" });
      expect(await queued(tx)).toHaveLength(1);
    }));

  it("lets the outside monitor see that the worker stopped", () =>
    rolledBack(async (tx) => {
      expect(
        await checkJobsHealth(
          "db",
          async () => tx,
          () => NOW,
        ),
      ).toEqual({ ok: false, jobs: "stale" });
      await run(tx, "server_metrics_collect", "ok", new Date(NOW.getTime() - 60_000));
      expect(
        await checkJobsHealth(
          "db",
          async () => tx,
          () => NOW,
        ),
      ).toEqual({ ok: true, jobs: "ok" });
    }));
});
