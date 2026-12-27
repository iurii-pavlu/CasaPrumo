import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/server/audit";
import { systemContext } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { bookPix, BookingError } from "@/server/payments/booking";
import type { ReceivedPix } from "@/server/payments/types";
import { payoutPeriodOf } from "@/server/payouts/accrual";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run, type World } from "../installer/world";

// B-24 on a real PostgreSQL, as the app role with row-level security: a received
// Pix is booked once by its EndToEndId, matched to the order's active charge by
// txid (paid or partially paid), or put in the unmatched inbox; every payment is
// income in the books; a paid order accrues its installers' pay into the month's
// payout, also when the order was paid in advance and closes at Finish.

const webhook = { provider: "mock", source: "webhook" } as const;
const ctx = systemContext("webhook");

function bank() {
  const store = createMemoryPixStore();
  return new InterMockAdapter({ webhookSecret: "", store });
}

const today = () => localDate(new Date());

/** Adds a pay model for the person, in force from `from` (default today), as the owner outside RLS. */
const payModel = (tx: DbExecutor, userId: string, type: string, params: object, from = today()) =>
  asOwner(tx, () =>
    tx.execute(
      sql`insert into pay_models (user_id, type, params, effective_from)
          values (${userId}, ${type}::pay_model_type, ${JSON.stringify(params)}::jsonb, ${from})`,
    ),
  );

/** Finishes B's job with the bank mock: the order then waits for its Pix charge. */
async function finishB(tx: DbExecutor, w: World) {
  const pix = bank();
  await readyToFinish(tx, w.installerB, w.jobB);
  const done = await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
  const [charge] = await rows<{ txid: string; amount_cents: string }>(
    tx,
    sql`select txid, amount_cents from pix_charges where order_id = ${w.orderB} and status = 'active'`,
  );
  return { pix, done, txid: charge.txid };
}

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const counts = (tx: DbExecutor) =>
  rows<{ payments: string; ledger: string; unmatched: string; accruals: string; audit: string }>(
    tx,
    sql`select (select count(*) from payments) as payments, (select count(*) from ledger_entries) as ledger,
               (select count(*) from unmatched_payments) as unmatched, (select count(*) from payout_accruals) as accruals,
               (select count(*) from audit_events) as audit`,
  ).then((r) => r[0]);

let seq = 0;
/** A Pix the bank sends straight to the key (no charge). */
function strayPix(over: Partial<ReceivedPix> = {}): ReceivedPix {
  seq += 1;
  return {
    e2eId: `E00000000${"202612171500"}${String(seq).padStart(11, "0")}`,
    txid: null,
    amountCents: 12_345,
    paidAt: new Date(),
    pixKey: "mock-pix-key@casaprumo.invalid",
    payerInfo: null,
    payerNameMasked: "Joana S.",
    refunds: [],
    ...over,
  };
}

describe("Pix booking (B-24)", () => {
  it("pays the order once, closes the charge, books income and accrues the installer's pay", async () => {
    await inWorld(async (tx, w) => {
      await payModel(tx, w.installerB, "pct_of_job", { share_bp: 4000 });
      const { pix, txid } = await finishB(tx, w);
      const { pix: received } = pix.simulatePayment({ txid, payerName: "Joana Silva" });

      const outcome = await bookPix(tx, ctx, received, webhook);
      expect(outcome).toMatchObject({
        kind: "booked",
        orderId: w.orderB,
        orderStatus: "paid",
        confirmedCents: 45_000,
        finalAmountCents: 45_000,
      });
      if (outcome.kind !== "booked") throw new Error("not booked");
      expect(outcome.paid?.accrual.accrued).toEqual([
        expect.objectContaining({ userId: w.installerB, amountCents: 18_000, rateBp: 4000 }),
      ]);

      const [order] = await rows<{ status: string; paid_at: Date }>(
        tx,
        sql`select status, paid_at from orders where id = ${w.orderB}`,
      );
      expect(order.status).toBe("paid");
      expect(new Date(order.paid_at).getTime()).toBe(received.paidAt.getTime());
      const [charge] = await rows<{ status: string; paid_at: Date }>(
        tx,
        sql`select status, paid_at from pix_charges where txid = ${txid}`,
      );
      expect(charge.status).toBe("paid");
      const [payment] = await rows<{
        order_id: string;
        pix_charge_id: string;
        raw_ref: string;
        payer_name_masked: string;
      }>(
        tx,
        sql`select order_id, pix_charge_id, raw_ref, payer_name_masked from payments where e2e_id = ${received.e2eId}`,
      );
      expect(payment).toMatchObject({ order_id: w.orderB, raw_ref: "mock:webhook" });
      expect(payment.payer_name_masked).not.toContain("Silva");
      const [income] = await rows<{
        type: string;
        category: string;
        amount_cents: string;
        order_id: string;
        city_id: string | null;
        description: string;
        date: string;
      }>(
        tx,
        sql`select type, category, amount_cents, order_id, city_id, description, date::text from ledger_entries
            where payment_id = ${outcome.paymentId}`,
      );
      expect(income).toMatchObject({ type: "income", category: "services", order_id: w.orderB });
      expect(Number(income.amount_cents)).toBe(45_000);
      expect(income.city_id).not.toBeNull();
      expect(income.description).toMatch(/^Оплата заказа #\d{4} · Pix$/);
      expect(income.date).toBe(localDate(received.paidAt));

      const period = payoutPeriodOf(localDate(received.paidAt), { payDay: 5 });
      const [payout] = await rows<{
        amount_cents: string;
        status: string;
        period_end: string;
        due_on: string;
      }>(
        tx,
        sql`select amount_cents, status, period_end::text, due_on::text from payouts
            where user_id = ${w.installerB} and period_start = ${period.periodStart}`,
      );
      expect(payout).toMatchObject({ status: "due", period_end: period.periodEnd, due_on: period.dueOn });
      expect(Number(payout.amount_cents)).toBe(18_000);

      // Every write is journalled in the same transaction.
      const journal = await rows<{ action: string; entity_type: string }>(
        tx,
        sql`select action, entity_type from audit_events where channel = 'webhook' order by seq`,
      );
      expect(journal.map((j) => `${j.entity_type}/${j.action}`)).toEqual(
        expect.arrayContaining([
          "payment/payment_received",
          "order/update",
          "ledger_entry/create",
          "payout/create",
          "payout_accrual/create",
        ]),
      );

      // The bank sends it again: nothing new, nothing journalled.
      const before = await counts(tx);
      const again = await bookPix(tx, ctx, received, webhook);
      expect(again).toEqual({
        kind: "duplicate",
        paymentId: outcome.paymentId,
        refundsReported: 0,
        refundCentsReported: 0,
      });
      expect(await counts(tx)).toEqual(before);
    });
  });

  it("books a smaller Pix as a partial payment, with no accrual yet", async () => {
    await inWorld(async (tx, w) => {
      await payModel(tx, w.installerB, "pct_of_job", { share_bp: 4000 });
      const { pix, txid } = await finishB(tx, w);
      const { pix: received } = pix.simulatePayment({ txid, amountCents: 20_000 });
      const outcome = await bookPix(tx, ctx, received, webhook);
      expect(outcome).toMatchObject({
        kind: "booked",
        orderStatus: "partially_paid",
        confirmedCents: 20_000,
        paid: null,
      });
      const [order] = await rows<{ status: string; paid_at: Date | null }>(
        tx,
        sql`select status, paid_at from orders where id = ${w.orderB}`,
      );
      expect(order).toEqual({ status: "partially_paid", paid_at: null });
      const [accruals] = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from payout_accruals where order_id = ${w.orderB}`,
      );
      expect(accruals.n).toBe("0");
      const [journal] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where action = 'payment_received' order by seq desc limit 1`,
      );
      expect(journal.summary_ru).toContain("сумма не совпала со счётом");
    });
  });

  it("notes an overpayment and still pays the order", async () => {
    await inWorld(async (tx, w) => {
      const { pix, txid } = await finishB(tx, w);
      const { pix: received } = pix.simulatePayment({ txid, amountCents: 50_000 });
      const outcome = await bookPix(tx, ctx, received, webhook);
      expect(outcome).toMatchObject({ kind: "booked", orderStatus: "paid", confirmedCents: 50_000 });
      const [journal] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where action = 'payment_received' order by seq desc limit 1`,
      );
      expect(journal.summary_ru).toContain("переплата R$");
    });
  });

  it("puts a Pix with no txid, an unknown txid or a closed charge in the unmatched inbox, as income", async () => {
    await inWorld(async (tx, w) => {
      const noTxid = await bookPix(tx, ctx, strayPix(), webhook);
      expect(noTxid).toMatchObject({ kind: "unmatched", reason: "no_txid", orderNumber: null });
      const unknown = await bookPix(tx, ctx, strayPix({ txid: "a".repeat(29) }), webhook);
      expect(unknown).toMatchObject({ kind: "unmatched", reason: "unknown_txid" });

      const { pix, txid } = await finishB(tx, w);
      await bookPix(tx, ctx, pix.simulatePayment({ txid }).pix, webhook);
      const late = await bookPix(tx, ctx, strayPix({ txid }), webhook);
      expect(late).toMatchObject({ kind: "unmatched", reason: "charge_closed" });
      if (late.kind !== "unmatched") throw new Error("not unmatched");
      expect(late.orderNumber).toMatch(/^#\d{4}$/);

      for (const outcome of [noTxid, unknown, late]) {
        if (outcome.kind !== "unmatched") throw new Error("not unmatched");
        const [payment] = await rows<{ order_id: string | null; pix_charge_id: string | null }>(
          tx,
          sql`select order_id, pix_charge_id from payments where id = ${outcome.paymentId}`,
        );
        expect(payment).toEqual({ order_id: null, pix_charge_id: null });
        const [inbox] = await rows<{ reason: string; resolved_at: Date | null }>(
          tx,
          sql`select reason, resolved_at from unmatched_payments where payment_id = ${outcome.paymentId}`,
        );
        expect(inbox).toEqual({ reason: outcome.reason, resolved_at: null });
        const [income] = await rows<{ order_id: string | null; description: string }>(
          tx,
          sql`select order_id, description from ledger_entries where payment_id = ${outcome.paymentId}`,
        );
        expect(income.order_id).toBeNull();
        expect(income.description).toBe("Pix без заказа · Joana S.");
      }
      // The paid order kept its one payment.
      const [paid] = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from payments where order_id = ${w.orderB}`,
      );
      expect(paid.n).toBe("1");
    });
  });

  it("journals refunds of a known Pix once and leaves the payment as it is", async () => {
    await inWorld(async (tx, w) => {
      const first = strayPix();
      const booked = await bookPix(tx, ctx, first, webhook);
      const refunded = { ...first, refunds: [{ id: "D1", amountCents: 2_000, status: "DEVOLVIDO" }] };
      // A refund done is booked as money that went back (S1d, tests/integration/payments/bank-refunds.test.ts).
      expect(await bookPix(tx, ctx, refunded, webhook)).toEqual({
        kind: "duplicate",
        paymentId: booked.paymentId,
        refundsReported: 1,
        refundCentsReported: 2_000,
        refundsBooked: { count: 1, cents: 2_000, undecided: 0, clashes: 0 },
      });
      expect(await bookPix(tx, ctx, refunded, webhook)).toMatchObject({ refundsReported: 0 });
      const journal = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where action = 'refund_reported' and entity_id = ${booked.paymentId}`,
      );
      expect(journal).toHaveLength(1);
      expect(journal[0].summary_ru).toContain("возврате");
      const [payment] = await rows<{ amount_cents: string; status: string }>(
        tx,
        sql`select amount_cents, status from payments where id = ${booked.paymentId}`,
      );
      expect(payment).toEqual({ amount_cents: "12345", status: "confirmed" });
      void w;
    });
  });

  it("journals the refunds a first delivery already carries, once", async () => {
    await inWorld(async (tx) => {
      const pix = strayPix({ refunds: [{ id: "D7", amountCents: 1_000, status: "EM_PROCESSAMENTO" }] });
      const booked = await bookPix(tx, ctx, pix, { provider: "mock", source: "reconcile" });
      expect(booked).toMatchObject({ kind: "unmatched", reason: "no_txid" });
      expect(await bookPix(tx, ctx, pix, webhook)).toMatchObject({ kind: "duplicate", refundsReported: 0 });
      const journal = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from audit_events where action = 'refund_reported' and entity_id = ${booked.paymentId}`,
      );
      expect(journal[0].n).toBe("1");
    });
  });

  it("refuses a record that is not a Pix, writing nothing", async () => {
    await inWorld(async (tx) => {
      const before = await counts(tx);
      await expect(bookPix(tx, ctx, strayPix({ e2eId: "not-an-id" }), webhook)).rejects.toBeInstanceOf(
        BookingError,
      );
      await expect(bookPix(tx, ctx, strayPix({ amountCents: 0 }), webhook)).rejects.toBeInstanceOf(
        BookingError,
      );
      expect(await counts(tx)).toEqual(before);
    });
  });
});

describe("Payout accrual (B-24)", () => {
  it("splits the pay by the order shares and leaves monthly pay to payroll, journalled", async () => {
    await inWorld(async (tx, w) => {
      await payModel(tx, w.installerB, "pct_of_job", { share_bp: 4000 });
      await payModel(tx, w.installerA, "fixed_plus_bonus", {
        monthly_cents: 250_000,
        bonus_per_order_cents: 3_000,
        bonus_after_orders: 20,
      });
      await asOwner(tx, async () => {
        await tx.execute(sql`update order_installers set share_bp = 6000 where order_id = ${w.orderB}`);
        await tx.execute(
          sql`insert into order_installers (order_id, user_id, share_bp) values (${w.orderB}, ${w.installerA}, 4000)`,
        );
      });
      const { pix, txid } = await finishB(tx, w);
      const outcome = await bookPix(tx, ctx, pix.simulatePayment({ txid }).pix, webhook);
      if (outcome.kind !== "booked" || !outcome.paid) throw new Error("not paid");
      // 45 000 × 40% × 60% = 10 800, the margin's installer pay.
      expect(outcome.paid.accrual.accrued).toEqual([
        expect.objectContaining({ userId: w.installerB, amountCents: 10_800, rateBp: 2400 }),
      ]);
      expect(outcome.paid.accrual.skipped).toEqual([
        expect.objectContaining({ userId: w.installerA, reason: "monthly_pay" }),
      ]);
      const [note] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_type = 'order' and entity_id = ${w.orderB} and section = 'finance'`,
      );
      expect(note.summary_ru).toContain("считается в зарплате");
    });
  });

  it("moves the pay to the next month when this month's payout is already paid", async () => {
    await inWorld(async (tx, w) => {
      await payModel(tx, w.installerB, "pct_of_job", { share_bp: 5000 });
      const period = payoutPeriodOf(today(), { payDay: 5 });
      const next = payoutPeriodOf(today(), { payDay: 5 }, 1);
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into payouts (user_id, period_start, period_end, due_on, amount_cents, status, paid_at, method)
              values (${w.installerB}, ${period.periodStart}, ${period.periodEnd}, ${period.dueOn}, 1000, 'paid', now(), 'pix')`,
        ),
      );
      const { pix, txid } = await finishB(tx, w);
      await bookPix(tx, ctx, pix.simulatePayment({ txid }).pix, webhook);
      const payouts = await rows<{ period_start: string; amount_cents: string; status: string }>(
        tx,
        sql`select period_start::text, amount_cents, status from payouts where user_id = ${w.installerB} order by period_start`,
      );
      expect(payouts).toEqual([
        { period_start: period.periodStart, amount_cents: "1000", status: "paid" },
        { period_start: next.periodStart, amount_cents: "22500", status: "due" },
      ]);
    });
  });

  it("adds a second paid order of the month to the same payout", async () => {
    await inWorld(async (tx, w) => {
      await payModel(tx, w.installerB, "pct_of_job", { share_bp: 4000 });
      const first = await finishB(tx, w);
      await bookPix(tx, ctx, first.pix.simulatePayment({ txid: first.txid }).pix, webhook);

      const second = await w.addJob({ installer: w.installerB, amountCents: 30_000 });
      const pix = bank();
      await readyToFinish(tx, w.installerB, second.jobId);
      await run(tx, w.installerB, second.jobId, { type: "finish" }, undefined, pix);
      const [charge] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${second.orderId} and status = 'active'`,
      );
      await bookPix(tx, ctx, pix.simulatePayment({ txid: charge.txid }).pix, webhook);

      const [payout] = await rows<{ amount_cents: string; n: string }>(
        tx,
        sql`select p.amount_cents, (select count(*) from payout_accruals a where a.payout_id = p.id) as n
            from payouts p where p.user_id = ${w.installerB} and p.status = 'due'`,
      );
      expect(payout).toEqual({ amount_cents: String(18_000 + 12_000), n: "2" });
    });
  });

  it("accrues an order paid in advance when the installer finishes it, with no Pix at all", async () => {
    await inWorld(async (tx, w) => {
      // In force on the day of the advance (yesterday): the pay model of the paid day counts.
      await payModel(
        tx,
        w.installerB,
        "pct_of_job",
        { share_bp: 4000 },
        localDate(new Date(Date.now() - 7 * 86_400_000)),
      );
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into payments (order_id, method, amount_cents, status, paid_at)
              values (${w.orderB}, 'cash', 45000, 'confirmed', now() - interval '1 day')`,
        ),
      );
      const pix = bank();
      await readyToFinish(tx, w.installerB, w.jobB);
      const done = await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
      expect(done.billing).toBeNull();
      expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
      const accruals = await rows<{ user_id: string; amount_cents: string; base_cents: string }>(
        tx,
        sql`select user_id, amount_cents, base_cents from payout_accruals where order_id = ${w.orderB}`,
      );
      expect(accruals).toEqual([{ user_id: w.installerB, amount_cents: "18000", base_cents: "45000" }]);
    });
  });

  it("puts an order paid by advances last month in the payout of the month the work is finished", async () => {
    await inWorld(async (tx, w) => {
      await payModel(tx, w.installerB, "pct_of_job", { share_bp: 4000 }, "2026-01-01");
      // An advance paid 40 days ago: always an earlier month than the Finish today.
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into payments (order_id, method, amount_cents, status, paid_at)
              values (${w.orderB}, 'transfer', 45000, 'confirmed', now() - interval '40 days')`,
        ),
      );
      await readyToFinish(tx, w.installerB, w.jobB);
      await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, bank());
      expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
      const payouts = await rows<{ period_start: string; amount_cents: string }>(
        tx,
        sql`select p.period_start::text as period_start, p.amount_cents from payout_accruals a
            join payouts p on p.id = a.payout_id where a.order_id = ${w.orderB}`,
      );
      expect(payouts).toEqual([
        { period_start: payoutPeriodOf(today(), { payDay: 5 }).periodStart, amount_cents: "18000" },
      ]);
    });
  });

  it("says in the order's journal when nobody on the order has a pay model", async () => {
    await inWorld(async (tx, w) => {
      const { pix, txid } = await finishB(tx, w);
      const outcome = await bookPix(tx, ctx, pix.simulatePayment({ txid }).pix, webhook);
      if (outcome.kind !== "booked" || !outcome.paid) throw new Error("not paid");
      expect(outcome.paid.accrual.accrued).toEqual([]);
      expect(outcome.paid.accrual.skipped).toEqual([expect.objectContaining({ reason: "no_pay_model" })]);
      const [note] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_type = 'order' and entity_id = ${w.orderB} and section = 'finance'`,
      );
      expect(note.summary_ru).toContain("нет модели оплаты");
    });
  });
});
