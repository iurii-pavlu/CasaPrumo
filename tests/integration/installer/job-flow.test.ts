import { sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import type { AuditContext, DbExecutor } from "@/server/audit";
import { loadInstallerDay } from "@/server/installer/day";
import { JobFlowError } from "@/server/installer/errors";
import { runJobCommand, type JobCommand } from "@/server/installer/service";
import { databaseUrl } from "../db/helpers";

// B-21a on a real PostgreSQL, as the app role (casaprumo_app) with row-level
// security (B-11): Start, the checklist, photos and Finish of the installer's
// own job, the order moving to "awaiting payment", idempotent repeats, the
// journal, and every refusal.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

interface World {
  installerA: string;
  installerB: string;
  /** Today's job of A: order job_scheduled, R$ 450,00, one visit. */
  jobA: string;
  orderA: string;
  /** Today's job of B. */
  jobB: string;
  orderB: string;
  /** Adds a job (and its order unless one is given) owned by the installer. */
  addJob: (opts: {
    installer: string;
    orderId?: string;
    status?: string;
    amountCents?: number | null;
    scheduled?: string;
  }) => Promise<{ jobId: string; orderId: string }>;
}

const run = (tx: DbExecutor, personId: string, jobId: string, command: JobCommand, now?: Date) => {
  const context: AuditContext = {
    actorType: "user",
    actorId: personId,
    actorRole: "installer",
    channel: "phone",
  };
  return runJobCommand(tx, context, { role: "installer", personId }, jobId, command, now);
};

/** A job made ready to finish: started, the whole checklist and two photos. */
async function readyToFinish(tx: DbExecutor, personId: string, jobId: string) {
  await run(tx, personId, jobId, { type: "start" });
  for (const item of ["vacuum", "floorProtection", "photos"] as const)
    await run(tx, personId, jobId, { type: "check", item, checked: true });
  await run(tx, personId, jobId, { type: "photo" });
  await run(tx, personId, jobId, { type: "photo" });
}

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof JobFlowError) return error.code;
    throw error;
  }
}

/** Seeds the demo plus two installers' jobs for today, then runs `fn` as the app role. Rolled back. */
async function inWorld(fn: (tx: DbExecutor, world: World) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await seedDemo(tx);
      // The demo leaves one job of its day running; these tests start from an idle installer.
      await tx.execute(
        sql`update jobs set finished_at = started_at + interval '2 hours' where started_at is not null and finished_at is null`,
      );

      const installerA = (
        await tx.execute<{ id: string }>(
          sql`select id from users where role = 'installer' and status = 'active' order by email limit 1`,
        )
      ).rows[0].id;
      const installerB = (
        await tx.execute<{ id: string }>(
          sql`insert into users (name, email, role, status) values ('Mestre Dois', 'mestre.dois@test.example', 'installer', 'active') returning id`,
        )
      ).rows[0].id;

      const addJob: World["addJob"] = async ({
        installer,
        orderId,
        status = "job_scheduled",
        amountCents = 45_000,
        scheduled = "now()",
      }) => {
        let order = orderId;
        if (!order) {
          order = (
            await tx.execute<{ id: string }>(
              sql`insert into orders (client_id, city_id, title, status, final_amount_cents)
                  select c.id, c.city_id, 'Cortina na sala', ${status}::order_status, ${amountCents}
                  from clients c where c.city_id is not null order by c.name limit 1
                  returning id`,
            )
          ).rows[0].id;
          await tx.execute(
            sql`insert into order_installers (order_id, user_id, share_bp) values (${order}, ${installer}, 10000)`,
          );
        }
        const jobId = (
          await tx.execute<{ id: string }>(
            sql`insert into jobs (order_id, installer_id, scheduled_at) values (${order}, ${installer}, ${sql.raw(scheduled)}) returning id`,
          )
        ).rows[0].id;
        return { jobId, orderId: order };
      };

      const a = await addJob({ installer: installerA });
      const b = await addJob({ installer: installerB });
      await tx.execute(sql`set local role casaprumo_app`);
      await fn(tx, {
        installerA,
        installerB,
        jobA: a.jobId,
        orderA: a.orderId,
        jobB: b.jobId,
        orderB: b.orderId,
        addJob,
      });
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

/** As the owner login (outside row-level security) for checks. */
async function asOwner<T>(tx: DbExecutor, fn: () => Promise<T>): Promise<T> {
  await tx.execute(sql`reset role`);
  try {
    return await fn();
  } finally {
    await tx.execute(sql`set local role casaprumo_app`);
  }
}

const orderStatusOf = async (tx: DbExecutor, orderId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ status: string }>(
      sql`select status from orders where id = ${orderId}`,
    );
    return rows[0].status;
  });

const journalOf = async (tx: DbExecutor, entityId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ section: string; action: string; channel: string }>(
      sql`select section, action, channel from audit_events where entity_id = ${entityId} order by seq`,
    );
    return rows.map((r) => `${r.section}/${r.action}/${r.channel}`);
  });

describe("installer job flow (B-21a)", () => {
  it("starts, ticks, counts photos and finishes; the order then waits for the amount", async () => {
    await inWorld(async (tx, w) => {
      const started = await run(tx, w.installerA, w.jobA, { type: "start" });
      expect(started.job.status).toBe("running");
      expect(started.job.startedAt).toBeTruthy();

      expect(await codeOf(run(tx, w.installerA, w.jobA, { type: "finish" }))).toBe("CHECKLIST_INCOMPLETE");
      for (const item of ["vacuum", "floorProtection", "photos"] as const)
        await run(tx, w.installerA, w.jobA, { type: "check", item, checked: true });
      expect(await codeOf(run(tx, w.installerA, w.jobA, { type: "finish" }))).toBe("PHOTOS_MISSING");
      await run(tx, w.installerA, w.jobA, { type: "photo" });
      const photo = await run(tx, w.installerA, w.jobA, { type: "photo" });
      expect(photo.job.photosAfter).toBe(2);

      const finished = await run(tx, w.installerA, w.jobA, { type: "finish" });
      expect(finished.job.status).toBe("awaitingPayment");
      expect(finished.billing).toMatchObject({ orderId: w.orderA, amountCents: 45_000, totalCents: 45_000 });
      expect(await orderStatusOf(tx, w.orderA)).toBe("awaiting_payment");

      // Nothing about money is written by Finish (B-23 creates the charge).
      const money = await asOwner(tx, async () => {
        const { rows } = await tx.execute<{ n: number }>(
          sql`select (select count(*) from pix_charges where order_id = ${w.orderA})::int
                   + (select count(*) from payments where order_id = ${w.orderA})::int as n`,
        );
        return rows[0].n;
      });
      expect(money).toBe(0);

      expect(await journalOf(tx, w.jobA)).toEqual([
        "jobs/job_start/phone",
        "jobs/update/phone",
        "jobs/update/phone",
        "jobs/update/phone",
        "jobs/photo_recorded/phone",
        "jobs/photo_recorded/phone",
        "jobs/job_finish/phone",
      ]);
      expect(await journalOf(tx, w.orderA)).toEqual(["orders/update/phone"]);
    });
  });

  it("answers a repeated Start or Finish with the job as stored and writes nothing", async () => {
    await inWorld(async (tx, w) => {
      await readyToFinish(tx, w.installerA, w.jobA);
      const again = await run(tx, w.installerA, w.jobA, { type: "start" });
      expect(again.repeated).toBe(true);
      const first = await run(tx, w.installerA, w.jobA, { type: "finish" });
      const second = await run(tx, w.installerA, w.jobA, { type: "finish" });
      expect(second).toMatchObject({ repeated: true, billing: null });
      expect(second.job.finishedAt).toBe(first.job.finishedAt);
      const entries = await journalOf(tx, w.jobA);
      expect(entries.filter((e) => e === "jobs/job_start/phone")).toHaveLength(1);
      expect(entries.filter((e) => e === "jobs/job_finish/phone")).toHaveLength(1);
    });
  });

  it("refuses another installer's job as if it did not exist", async () => {
    await inWorld(async (tx, w) => {
      expect(await codeOf(run(tx, w.installerA, w.jobB, { type: "start" }))).toBe("JOB_NOT_FOUND");
      expect(await codeOf(run(tx, w.installerA, "not-a-uuid", { type: "start" }))).toBe("JOB_NOT_FOUND");
      expect(await journalOf(tx, w.jobB)).toEqual([]);
    });
  });

  it("refuses a person who is not an active installer", async () => {
    await inWorld(async (tx, w) => {
      await asOwner(tx, () =>
        tx.execute(sql`update users set status = 'inactive' where id = ${w.installerA}`),
      );
      expect(await codeOf(run(tx, w.installerA, w.jobA, { type: "start" }))).toBe("FORBIDDEN");
    });
  });

  it("keeps one job running at a time and later days for their day", async () => {
    await inWorld(async (tx, w) => {
      const second = await asOwner(tx, () => w.addJob({ installer: w.installerA }));
      const tomorrow = await asOwner(tx, () =>
        w.addJob({ installer: w.installerA, scheduled: "now() + interval '2 days'" }),
      );
      await run(tx, w.installerA, w.jobA, { type: "start" });
      expect(await codeOf(run(tx, w.installerA, second.jobId, { type: "start" }))).toBe("OTHER_JOB_RUNNING");
      expect(await codeOf(run(tx, w.installerA, tomorrow.jobId, { type: "start" }))).toBe("NOT_DUE_YET");
    });
  });

  it("reads the min photos from the setting jobs.rules", async () => {
    await inWorld(async (tx, w) => {
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into settings (key, value, version, effective_from) values ('jobs.rules', '{"minPhotosAfter": 3}', 1, now() - interval '1 minute')`,
        ),
      );
      await readyToFinish(tx, w.installerA, w.jobA);
      const refused = await run(tx, w.installerA, w.jobA, { type: "finish" }).catch((e: JobFlowError) => e);
      expect(refused).toBeInstanceOf(JobFlowError);
      expect((refused as JobFlowError).details).toEqual({ have: 2, need: 3 });
      await run(tx, w.installerA, w.jobA, { type: "photo" });
      expect((await run(tx, w.installerA, w.jobA, { type: "finish" })).job.status).toBe("awaitingPayment");
    });
  });

  it("does not bill an order without an amount, and bills only after its last visit", async () => {
    await inWorld(async (tx, w) => {
      const noAmount = await asOwner(tx, () => w.addJob({ installer: w.installerB, amountCents: null }));
      await readyToFinish(tx, w.installerB, w.jobB);
      await run(tx, w.installerB, w.jobB, { type: "finish" });
      await readyToFinish(tx, w.installerB, noAmount.jobId);
      expect(await codeOf(run(tx, w.installerB, noAmount.jobId, { type: "finish" }))).toBe("AMOUNT_MISSING");

      const secondVisit = await asOwner(tx, () => w.addJob({ installer: w.installerA, orderId: w.orderA }));
      await readyToFinish(tx, w.installerA, w.jobA);
      expect((await run(tx, w.installerA, w.jobA, { type: "finish" })).billing).toBeNull();
      expect(await orderStatusOf(tx, w.orderA)).toBe("job_scheduled");
      await readyToFinish(tx, w.installerA, secondVisit.jobId);
      expect((await run(tx, w.installerA, secondVisit.jobId, { type: "finish" })).billing?.amountCents).toBe(
        45_000,
      );
      expect(await orderStatusOf(tx, w.orderA)).toBe("awaiting_payment");
    });
  });

  it("counts an advance: the order waits for the rest, or is paid already", async () => {
    await inWorld(async (tx, w) => {
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into payments (order_id, method, amount_cents, status, paid_at) values (${w.orderA}, 'cash', 10000, 'confirmed', now())`,
        ),
      );
      await readyToFinish(tx, w.installerA, w.jobA);
      const finished = await run(tx, w.installerA, w.jobA, { type: "finish" });
      expect(finished.billing).toMatchObject({ amountCents: 35_000, totalCents: 45_000 });
      expect(await orderStatusOf(tx, w.orderA)).toBe("partially_paid");

      await asOwner(tx, () =>
        tx.execute(
          sql`insert into payments (order_id, method, amount_cents, status, paid_at) values (${w.orderB}, 'transfer', 45000, 'confirmed', now())`,
        ),
      );
      await readyToFinish(tx, w.installerB, w.jobB);
      const paid = await run(tx, w.installerB, w.jobB, { type: "finish" });
      expect(paid.billing).toBeNull();
      expect(paid.job.status).toBe("paid");
      expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
      // The deferred money check of migration 0006 runs at commit; run it now.
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("shows the installer their own day only (B-11), with the amount still due", async () => {
    await inWorld(async (tx, w) => {
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into payments (order_id, method, amount_cents, status, paid_at) values (${w.orderA}, 'cash', 10000, 'confirmed', now())`,
        ),
      );
      const day = await withRowScope(
        tx,
        rowScopeOf({ role: "installer", personId: w.installerA }),
        (scoped) => loadInstallerDay(scoped, { personId: w.installerA, name: "Mestre" }, new Date()),
      );
      expect(day.source).toBe("db");
      expect(day.jobs.map((j) => j.id)).toContain(w.jobA);
      expect(day.jobs.map((j) => j.id)).not.toContain(w.jobB);
      expect(day.progress[w.jobA].status).toBe("ready");
      expect(day.jobs.find((j) => j.id === w.jobA)?.amountCents).toBe(35_000);
      expect(day.minPhotosAfter).toBe(2);
    });
  });
});
