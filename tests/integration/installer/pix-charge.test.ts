import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit";
import { loadInstallerDay } from "@/server/installer/day";
import { createMemoryPixStore, InterMockAdapter, PixError } from "@/server/payments";
import type { PixProvider } from "@/server/payments/types";
import { asOwner, inWorld, journalOf, orderStatusOf, readyToFinish, run } from "./world";

// B-23 on a real PostgreSQL, as the app role with row-level security: the
// installer's Finish asks for the order's Pix charge (invariant 3), for the
// amount still due as the database has it, once; a repeat shows the same QR,
// a QR that ran out is replaced under a new txid, a bank that does not answer
// leaves the job finished with a retry, and every write has its journal entry.

/** A bank mock with a clock the test moves. */
function bank(start = new Date()) {
  const clock = { now: start };
  const store = createMemoryPixStore();
  const pix = new InterMockAdapter({ webhookSecret: "", store, now: () => clock.now });
  return { pix, store, clock, later: (minutes: number) => new Date(clock.now.getTime() + minutes * 60_000) };
}

const chargesOf = (tx: DbExecutor, orderId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{
      id: string;
      txid: string;
      amount_cents: string;
      status: string;
      provider: string;
      expires_at: Date;
      created_at: Date;
    }>(
      sql`select id, txid, amount_cents, status, provider, expires_at, created_at
          from pix_charges where order_id = ${orderId} order by created_at, txid`,
    );
    return rows.map((r) => ({ ...r, amount_cents: Number(r.amount_cents) }));
  });

/** Every journal entry about the order's charges. */
const chargeJournal = (tx: DbExecutor, orderId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ action: string; summary_ru: string }>(
      sql`select action, summary_ru from audit_events
          where entity_type = 'pix_charge' and entity_id in (select id::text from pix_charges where order_id = ${orderId})
          order by seq`,
    );
    return rows;
  });

const hex = (orderId: string) => orderId.replaceAll("-", "");

describe("Pix charge on Finish (B-23)", () => {
  it("makes one charge for the order's amount with a txid from the order, journaled", async () => {
    await inWorld(async (tx, w) => {
      const { pix } = bank();
      await readyToFinish(tx, w.installerA, w.jobA);
      const finished = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);

      expect(finished.job.status).toBe("awaitingPayment");
      expect(finished.job.pix).toMatchObject({ state: "active", amountCents: 45_000, testMode: true });
      const charges = await chargesOf(tx, w.orderA);
      expect(charges).toHaveLength(1);
      expect(charges[0]).toMatchObject({
        txid: `${hex(w.orderA)}001`,
        amount_cents: 45_000,
        status: "active",
        provider: "mock",
      });
      expect(charges[0].txid).toMatch(/^[a-zA-Z0-9]{26,35}$/);
      // 60 minutes by default (setting pix.rules).
      const at = await pix.getCharge(charges[0].txid);
      expect(at.expiresAt.getTime() - at.createdAt.getTime()).toBe(60 * 60_000);
      expect(at.amountCents).toBe(45_000);

      const journal = await chargeJournal(tx, w.orderA);
      expect(journal.map((j) => j.action)).toEqual(["create"]);
      expect(journal[0].summary_ru).toContain("тестовый режим");
      expect(await orderStatusOf(tx, w.orderA)).toBe("awaiting_payment");
      // The deferred money checks of migration 0006 hold (an active charge on an order that waits).
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("shows the same QR on a repeated Finish and writes nothing", async () => {
    await inWorld(async (tx, w) => {
      const { pix } = bank();
      await readyToFinish(tx, w.installerA, w.jobA);
      const first = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      const again = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      expect(again.repeated).toBe(true);
      expect(again.job.pix).toEqual(first.job.pix);
      expect(await chargesOf(tx, w.orderA)).toHaveLength(1);
      expect((await chargeJournal(tx, w.orderA)).map((j) => j.action)).toEqual(["create"]);
    });
  });

  it("charges what is still due after an advance, never more", async () => {
    await inWorld(async (tx, w) => {
      const { pix } = bank();
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into payments (order_id, method, amount_cents, status, paid_at) values (${w.orderA}, 'cash', 10000, 'confirmed', now())`,
        ),
      );
      await readyToFinish(tx, w.installerA, w.jobA);
      const finished = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      expect(finished.job.pix).toMatchObject({ state: "active", amountCents: 35_000 });
      expect((await chargesOf(tx, w.orderA))[0].amount_cents).toBe(35_000);
      expect(await orderStatusOf(tx, w.orderA)).toBe("partially_paid");
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("makes no charge for an order paid in advance, nor before its last visit", async () => {
    await inWorld(async (tx, w) => {
      const { pix } = bank();
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into payments (order_id, method, amount_cents, status, paid_at) values (${w.orderB}, 'transfer', 45000, 'confirmed', now())`,
        ),
      );
      await readyToFinish(tx, w.installerB, w.jobB);
      const paid = await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
      expect(paid.job.status).toBe("paid");
      expect(paid.job.pix).toBeUndefined();
      expect(await chargesOf(tx, w.orderB)).toHaveLength(0);

      const second = await asOwner(tx, () => w.addJob({ installer: w.installerA, orderId: w.orderA }));
      await readyToFinish(tx, w.installerA, w.jobA);
      const first = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      expect(first.job.pix).toBeUndefined();
      expect(await chargesOf(tx, w.orderA)).toHaveLength(0);
      await readyToFinish(tx, w.installerA, second.jobId);
      const last = await run(tx, w.installerA, second.jobId, { type: "finish" }, undefined, pix);
      expect(last.job.pix).toMatchObject({ state: "active", amountCents: 45_000 });
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("replaces a QR that ran out with a new txid, closing the old one", async () => {
    await inWorld(async (tx, w) => {
      const { pix, clock, later } = bank();
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, clock.now, pix);

      clock.now = later(61);
      const renewed = await run(tx, w.installerA, w.jobA, { type: "finish" }, clock.now, pix);
      expect(renewed.job.pix).toMatchObject({ state: "active", amountCents: 45_000 });
      const charges = await chargesOf(tx, w.orderA);
      expect(charges.map((c) => [c.txid.slice(-3), c.status])).toEqual([
        ["001", "expired"],
        ["002", "active"],
      ]);
      expect((await chargeJournal(tx, w.orderA)).map((j) => j.action)).toEqual([
        "create",
        "update",
        "create",
      ]);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("never makes a second QR for a charge the bank has paid and not booked yet", async () => {
    await inWorld(async (tx, w) => {
      const { pix, clock, later } = bank();
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, clock.now, pix);
      const [charge] = await chargesOf(tx, w.orderA);
      pix.simulatePayment({ txid: charge.txid });

      clock.now = later(61);
      const again = await run(tx, w.installerA, w.jobA, { type: "finish" }, clock.now, pix);
      expect(again.job.pix).toEqual({ state: "confirming", amountCents: 45_000, testMode: true });
      expect(await chargesOf(tx, w.orderA)).toHaveLength(1);
    });
  });

  it("refuses to show a QR for an amount that is no longer due", async () => {
    await inWorld(async (tx, w) => {
      const { pix } = bank();
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      // The owner records cash after the QR was made: the QR's amount is no longer what is due.
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into payments (order_id, method, amount_cents, status, paid_at) values (${w.orderA}, 'cash', 5000, 'confirmed', now())`,
        ),
      );
      const again = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      expect(again.job.pix).toEqual({ state: "error", code: "CHARGE_STALE" });
      expect(await chargesOf(tx, w.orderA)).toHaveLength(1);
    });
  });

  it("keeps the job finished when the bank does not answer, and makes the QR on the retry", async () => {
    await inWorld(async (tx, w) => {
      const { pix } = bank();
      const down: PixProvider = {
        name: "inter",
        createCharge: async () => {
          throw new PixError("PROVIDER_UNAVAILABLE", "bank down");
        },
        getCharge: pix.getCharge.bind(pix),
        cancelCharge: pix.cancelCharge.bind(pix),
        getReceivedPix: pix.getReceivedPix.bind(pix),
        listReceivedPix: pix.listReceivedPix.bind(pix),
        parseWebhook: pix.parseWebhook.bind(pix),
      };
      await readyToFinish(tx, w.installerA, w.jobA);
      const finished = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, down);
      expect(finished.job.status).toBe("awaitingPayment");
      expect(finished.job.pix).toEqual({ state: "error", code: "PIX_UNAVAILABLE" });
      expect(await orderStatusOf(tx, w.orderA)).toBe("awaiting_payment");
      expect(await chargesOf(tx, w.orderA)).toHaveLength(0);
      expect(await journalOf(tx, w.jobA)).toContain("jobs/job_finish/phone");

      const retry = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      expect(retry.job.pix).toMatchObject({ state: "active", amountCents: 45_000 });
      expect(await chargesOf(tx, w.orderA)).toHaveLength(1);
    });
  });

  it("skips a txid the bank holds from a rolled-back attempt for another amount", async () => {
    await inWorld(async (tx, w) => {
      const { pix } = bank();
      // An earlier Finish reached the bank, then its transaction rolled back; the amount changed since.
      await pix.createCharge({ txid: `${hex(w.orderA)}001`, amountCents: 50_000, expiresInSeconds: 3600 });
      await readyToFinish(tx, w.installerA, w.jobA);
      const finished = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      expect(finished.job.pix).toMatchObject({ state: "active", amountCents: 45_000 });
      expect((await chargesOf(tx, w.orderA)).map((c) => c.txid.slice(-3))).toEqual(["002"]);
    });
  });

  it("never reuses a txid: after a skipped one and a bank that forgot its charges, the next attempt is new", async () => {
    await inWorld(async (tx, w) => {
      const first = bank();
      // 001 is held at the bank for another amount (a rolled-back call), so the QR gets 002.
      await first.pix.createCharge({
        txid: `${hex(w.orderA)}001`,
        amountCents: 50_000,
        expiresInSeconds: 3600,
      });
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, first.clock.now, first.pix);
      // The stand-in bank restarts with an empty store, and the QR is near its end.
      const restarted = bank(first.later(59));
      const renewed = await run(
        tx,
        w.installerA,
        w.jobA,
        { type: "finish" },
        restarted.clock.now,
        restarted.pix,
      );
      expect(renewed.job.pix).toMatchObject({ state: "active", amountCents: 45_000 });
      expect((await chargesOf(tx, w.orderA)).map((c) => [c.txid.slice(-3), c.status])).toEqual([
        ["002", "cancelled"],
        ["003", "active"],
      ]);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("puts no second QR next to a live charge the real bank says it does not know", async () => {
    await inWorld(async (tx, w) => {
      const { pix, clock, later } = bank();
      const real: PixProvider = {
        name: "inter",
        createCharge: (input) => pix.createCharge(input),
        getCharge: () => Promise.reject(new PixError("CHARGE_NOT_FOUND", "no such Pix charge")),
        cancelCharge: (txid) => pix.cancelCharge(txid),
        getReceivedPix: (e2eId) => pix.getReceivedPix(e2eId),
        listReceivedPix: (from, to, page) => pix.listReceivedPix(from, to, page),
        parseWebhook: (delivery) => pix.parseWebhook(delivery),
      };
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, clock.now, real);
      clock.now = later(59);
      const again = await run(tx, w.installerA, w.jobA, { type: "finish" }, clock.now, real);
      expect(again.job.pix).toEqual({ state: "error", code: "FAILED" });
      expect((await chargesOf(tx, w.orderA)).map((c) => c.status)).toEqual(["active"]);
    });
  });

  it("reads the QR lifetime from the setting pix.rules", async () => {
    await inWorld(async (tx, w) => {
      const { pix } = bank();
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into settings (key, value, version, effective_from) values ('pix.rules', '{"chargeExpiresMinutes": 15}', 1, now() - interval '1 minute')`,
        ),
      );
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      const [charge] = await chargesOf(tx, w.orderA);
      const at = await pix.getCharge(charge.txid);
      expect(at.expiresAt.getTime() - at.createdAt.getTime()).toBe(15 * 60_000);
    });
  });

  it("shows the QR on the installer's own day only (B-11)", async () => {
    await inWorld(async (tx, w) => {
      const { pix } = bank();
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      const dayA = await withRowScope(
        tx,
        rowScopeOf({ role: "installer", personId: w.installerA }),
        (scoped) => loadInstallerDay(scoped, { personId: w.installerA, name: "Mestre" }, new Date()),
      );
      expect(dayA.progress[w.jobA].pix).toMatchObject({ state: "active", amountCents: 45_000 });
      expect(dayA.pixTestMode).toBe(true);

      // Installer B reads no charge of A's order, even by asking for it directly.
      const seen = await withRowScope(
        tx,
        rowScopeOf({ role: "installer", personId: w.installerB }),
        (scoped) =>
          scoped.execute<{ n: number }>(
            sql`select count(*)::int as n from pix_charges where order_id = ${w.orderA}`,
          ),
      );
      expect(seen.rows[0].n).toBe(0);
    });
  });
});
