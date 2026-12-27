import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/server/audit";
import { systemContext } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { bookPix } from "@/server/payments/booking";
import { lateRefundWindows, sweepLateRefunds } from "@/server/payments/late-refunds";
import type { PixProvider, ReceivedPix } from "@/server/payments/types";
import { pixLateRefundsJob } from "@/server/jobs/pix-late-refunds";
import type { Database } from "@/db/client";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run } from "../installer/world";

// S1d-3 on a real PostgreSQL, as the app role with row-level security: a devolução the bank
// makes on a Pix older than the reconcile window is read by the nightly run over the last
// 100 days, in windows of at most 7 days, and booked once; a Pix the panel does not know is
// left to the reconcile run; a window the bank does not answer fails the run, the rest is read.

const ctx = systemContext("webhook");
const DAY = 24 * 60 * 60 * 1000;

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

describe("late devoluções (S1d-3)", () => {
  it("covers 100 days in windows of at most 7 days", () => {
    const to = new Date("2026-12-27T05:10:00Z");
    const windows = lateRefundWindows(new Date(to.getTime() - 100 * DAY), to);
    expect(windows).toHaveLength(15);
    expect(windows.every((w) => w.to.getTime() - w.from.getTime() <= 7 * DAY)).toBe(true);
    expect(windows.at(-1)!.to).toEqual(to);
  });

  it("books a refund made 45 days after its Pix once, and leaves an unknown Pix alone", async () => {
    await inWorld(async (tx, w) => {
      const store = createMemoryPixStore();
      const bank = new InterMockAdapter({ webhookSecret: "", store });
      await readyToFinish(tx, w.installerB, w.jobB);
      await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, bank);
      const [charge] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${w.orderB} and status = 'active'`,
      );
      const { pix } = bank.simulatePayment({ txid: charge!.txid, payerName: "Joana Silva" });
      // The Pix came 45 days ago and was booked then; the devolução is made today.
      const old: ReceivedPix = { ...pix, paidAt: new Date(Date.now() - 45 * DAY) };
      store.putPix(old);
      const booked = await bookPix(tx, ctx, old, { provider: "mock", source: "webhook" });
      expect(booked).toMatchObject({ kind: "booked", orderStatus: "paid" });
      store.putPix({ ...old, refunds: [{ id: "DLATE1", amountCents: 10_000, status: "DEVOLVIDO" }] });
      // A Pix the panel never saw, with a refund: the reconcile run's, not booked here.
      store.putPix({
        ...old,
        e2eId: "E00000000202612271500UNKNOWN0001",
        txid: null,
        refunds: [{ id: "DLATE2", amountCents: 1_000, status: "DEVOLVIDO" }],
      });

      const first = await sweepLateRefunds(tx, bank);
      expect(first).toMatchObject({ windows: 15, failedWindows: 0, checked: 1, unknown: 1, skipped: [] });
      expect(first.booked.map((b) => b.outcome)).toEqual([
        expect.objectContaining({
          kind: "duplicate",
          refundsBooked: expect.objectContaining({ count: 1, cents: 10_000 }),
        }),
      ]);
      expect(await orderStatusOf(tx, w.orderB)).toBe("partially_paid");
      const again = await sweepLateRefunds(tx, bank);
      expect(again).toMatchObject({ checked: 1, booked: [] });
      const refunds = await rows<{ bank_refund_id: string }>(
        tx,
        sql`select bank_refund_id from payment_refunds where source = 'bank'`,
      );
      expect(refunds).toEqual([{ bank_refund_id: "DLATE1" }]);
      expect(
        await rows(tx, sql`select id from payments where e2e_id = 'E00000000202612271500UNKNOWN0001'`),
      ).toEqual([]);
    });
  });

  it("journals and tells an old Pix whose record cannot be read once, not every night (review Z1)", async () => {
    await inWorld(async (tx) => {
      const bank = new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
      const odd: PixProvider = Object.assign(Object.create(bank) as PixProvider, {
        listReceivedPix: async (from: Date, to: Date, page: number) => {
          const listed = await bank.listReceivedPix(from, to, page);
          const oldWindow = to.getTime() < Date.now() - 30 * DAY;
          return oldWindow && page === 0
            ? { ...listed, unreadable: [{ ref: "raw:00000000000000bb", index: 0 }] }
            : listed;
        },
      });
      const job = pixLateRefundsJob(() => odd);
      const runJob = () =>
        job.run({
          db: tx as unknown as Database,
          data: {},
          attempt: 1,
          signal: new AbortController().signal,
        });
      await runJob();
      const told = () =>
        rows<{ text: string }>(
          tx,
          sql`select texts ->> 'ru' as text from notification_outbox where event_type = 'pixAttention'`,
        );
      expect(await told()).toEqual([
        { text: expect.stringContaining("записи банка, которые не прочитать: 1") },
      ]);
      const journal = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_type = 'pix_reconcile' and diff -> 'after' ->> 'run' = 'late_refunds'`,
      );
      expect(journal).toHaveLength(1);
      expect(journal[0]!.summary_ru).toContain("запись банка не прочитать 1");
      // The next night: the same record, nothing new for the journal or the owner.
      const second = await sweepLateRefunds(tx, odd);
      expect(second).toMatchObject({ unreadable: ["raw:00000000000000bb"], alert: null });
      await runJob();
      expect(await told()).toHaveLength(1);
    });
  });

  it("counts a window cut at the page limit as not read (review Z3)", async () => {
    await inWorld(async (tx) => {
      const bank = new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
      const endless: PixProvider = Object.assign(Object.create(bank) as PixProvider, {
        listReceivedPix: async (from: Date, to: Date, page: number) => ({
          ...(await bank.listReceivedPix(from, to, 0)),
          page,
          pageCount: to.getTime() > Date.now() - DAY ? 1000 : 1,
        }),
      });
      const result = await sweepLateRefunds(tx, endless);
      expect(result).toMatchObject({ cutWindows: 1, failedWindows: 1 });
    });
  });

  it("reads the other windows when the bank does not answer one, then fails the run", async () => {
    await inWorld(async (tx) => {
      const bank = new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
      let calls = 0;
      const flaky: PixProvider = Object.assign(Object.create(bank) as PixProvider, {
        listReceivedPix: async (from: Date, to: Date, page: number) => {
          calls += 1;
          if (calls === 3) throw new Error("timeout");
          return bank.listReceivedPix(from, to, page);
        },
      });
      const result = await sweepLateRefunds(tx, flaky);
      expect(result).toMatchObject({ windows: 15, failedWindows: 1 });
      expect(calls).toBe(15);
      const job = pixLateRefundsJob(() => flaky);
      calls = 0;
      await expect(
        job.run({
          db: tx as unknown as Database,
          data: {},
          attempt: 1,
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(/1 of 15 windows not listed/);
    });
  });
});
