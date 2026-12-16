import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { loadInstallerDay } from "@/server/installer/day";
import { JobFlowError } from "@/server/installer/errors";
import { asOwner, codeOf, inWorld, journalOf, orderStatusOf, readyToFinish, run } from "./world";

// B-21a on a real PostgreSQL, as the app role (casaprumo_app) with row-level
// security (B-11): Start, the checklist, photos and Finish of the installer's
// own job, the order moving to "awaiting payment", idempotent repeats, the
// journal, and every refusal.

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

      // Finish books no money: the only money row is the Pix charge it asks for (B-23).
      const money = await asOwner(tx, async () => {
        const { rows } = await tx.execute<{ charges: number; payments: number }>(
          sql`select (select count(*) from pix_charges where order_id = ${w.orderA})::int as charges,
                     (select count(*) from payments where order_id = ${w.orderA})::int as payments`,
        );
        return rows[0];
      });
      expect(money).toEqual({ charges: 1, payments: 0 });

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
