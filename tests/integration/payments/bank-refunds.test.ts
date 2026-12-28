import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/server/audit";
import { systemContext, withAudit } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { bookPix } from "@/server/payments/booking";
import { refundsRu } from "@/server/payments/bank-refunds";
import {
  bookClashAsOther,
  cancelRefund,
  matchClash,
  recordRefund,
  RefundError,
} from "@/server/payments/refunds";
import { checkBooks } from "@/server/finance/books-check";
import { recordManualPayment } from "@/server/payments/manual";
import { payInstallerPayout } from "@/server/payouts/payouts";
import { reconcileReceivedPix, reconcileWindow } from "@/server/payments/reconcile";
import type { PixProvider } from "@/server/payments/types";
import { parseReceivedPix } from "@/server/payments/webhook";
import type { PixRefund, ReceivedPix } from "@/server/payments/types";
import { matchClashAsShown } from "@/server/payments/clash-shown";
import { loadFinanceData } from "@/server/repositories/db/finance";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run, type World } from "../installer/world";

// S1d on a real PostgreSQL, as the app role with row-level security: a refund
// the bank reports `DEVOLVIDO` becomes money that went back (a bank refund row,
// its minus line, the order's state from its received money), once by its id;
// one that would exceed the Pix waits as a clash with the owner's urgent message.

const webhook = { provider: "mock", source: "webhook" } as const;
const reconcile = { provider: "mock", source: "reconcile" } as const;
const ctx = systemContext("webhook");

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

/** Finishes B's job (R$ 450,00) with the bank mock; the order then waits for its Pix charge. */
async function finishB(tx: DbExecutor, w: World, store = createMemoryPixStore()) {
  const pix = new InterMockAdapter({ webhookSecret: "", store });
  await readyToFinish(tx, w.installerB, w.jobB);
  await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
  const [charge] = await rows<{ txid: string }>(
    tx,
    sql`select txid from pix_charges where order_id = ${w.orderB} and status = 'active'`,
  );
  return { pix, txid: charge.txid };
}

let seq = 0;
function strayPix(over: Partial<ReceivedPix> = {}): ReceivedPix {
  seq += 1;
  return {
    e2eId: `E00000000${"202612271500"}${String(seq).padStart(11, "0")}`,
    txid: null,
    amountCents: 12_345,
    paidAt: new Date(Date.now() - 3_600_000),
    pixKey: "mock-pix-key@casaprumo.invalid",
    payerInfo: null,
    payerNameMasked: "Joana S.",
    refunds: [],
    ...over,
  };
}

const devolvido = (id: string, amountCents: number, refundedAt?: Date): PixRefund => ({
  id,
  amountCents,
  status: "DEVOLVIDO",
  ...(refundedAt && { refundedAt }),
});

const refundsOf = (tx: DbExecutor, paymentId: string) =>
  rows<{
    id: string;
    amount_cents: string;
    source: string;
    bank_refund_id: string;
    method: string | null;
    order_action: string | null;
    order_id: string | null;
    refunded_at: Date;
  }>(
    tx,
    sql`select id, amount_cents, source, bank_refund_id, method, order_action, order_id, refunded_at
        from payment_refunds where payment_id = ${paymentId} order by refunded_at, bank_refund_id`,
  );

const minusLinesOf = (tx: DbExecutor, paymentId: string) =>
  rows<{ amount_cents: string; type: string; method: string; date: string; order_id: string | null }>(
    tx,
    sql`select l.amount_cents, l.type, l.method, l.date::text as date, l.order_id from ledger_entries l
        join payment_refunds r on r.id = l.refund_id where r.payment_id = ${paymentId} and l.deleted_at is null`,
  );

describe("bank refunds (S1d, rule 5)", () => {
  it("books a DEVOLVIDO refund of a known Pix once, with its minus line; nothing to decide on no order", async () => {
    await inWorld(async (tx) => {
      const pix = strayPix();
      const first = await bookPix(tx, ctx, pix, webhook);
      const at = new Date(Date.now() - 600_000);
      const refunded = { ...pix, refunds: [devolvido("D1", 2_000, at)] };
      expect(await bookPix(tx, ctx, refunded, webhook)).toEqual({
        kind: "duplicate",
        paymentId: first.paymentId,
        refundsReported: 1,
        refundCentsReported: 2_000,
        refundsBooked: { count: 1, cents: 2_000, undecided: 0, clashes: 0 },
      });
      expect(await bookPix(tx, ctx, refunded, webhook)).toEqual({
        kind: "duplicate",
        paymentId: first.paymentId,
        refundsReported: 0,
        refundCentsReported: 0,
      });
      const [refund, ...more] = await refundsOf(tx, first.paymentId);
      expect(more).toEqual([]);
      expect(refund).toMatchObject({
        amount_cents: "2000",
        source: "bank",
        bank_refund_id: "D1",
        method: null,
        order_action: "none",
        order_id: null,
      });
      expect(new Date(refund.refunded_at).getTime()).toBe(at.getTime());
      expect(await minusLinesOf(tx, first.paymentId)).toEqual([
        { amount_cents: "-2000", type: "income", method: "pix", date: localDate(at), order_id: null },
      ]);
      const [payment] = await rows<{ amount_cents: string; status: string }>(
        tx,
        sql`select amount_cents, status from payments where id = ${first.paymentId}`,
      );
      expect(payment).toEqual({ amount_cents: "12345", status: "confirmed" });
    });
  });

  it("only reports a refund in processing, and books it when the bank says it went back", async () => {
    await inWorld(async (tx) => {
      const pix = strayPix({ refunds: [{ id: "D2", amountCents: 1_000, status: "EM_PROCESSAMENTO" }] });
      const first = await bookPix(tx, ctx, pix, reconcile);
      expect(first).not.toHaveProperty("refundsBooked");
      expect(await refundsOf(tx, first.paymentId)).toEqual([]);
      const done = await bookPix(tx, ctx, { ...pix, refunds: [devolvido("D2", 1_000)] }, webhook);
      expect(done).toMatchObject({ kind: "duplicate", refundsBooked: { count: 1, cents: 1_000 } });
      const failed = await bookPix(
        tx,
        ctx,
        strayPix({ refunds: [{ id: "D3", amountCents: 500, status: "NAO_REALIZADO" }] }),
        reconcile,
      );
      expect(await refundsOf(tx, failed.paymentId)).toEqual([]);
    });
  });

  it("does not pay an order with a Pix the bank had already given back", async () => {
    await inWorld(async (tx, w) => {
      const { pix, txid } = await finishB(tx, w);
      const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
      const outcome = await bookPix(tx, ctx, { ...paid, refunds: [devolvido("D4", 45_000)] }, reconcile);
      expect(outcome).toMatchObject({
        kind: "booked",
        orderStatus: "awaiting_payment",
        confirmedCents: 0,
        paid: null,
        refundsBooked: { count: 1, cents: 45_000, undecided: 1, clashes: 0 },
      });
      expect(await orderStatusOf(tx, w.orderB)).toBe("awaiting_payment");
      const [refund] = await refundsOf(tx, outcome.paymentId);
      expect(refund).toMatchObject({ source: "bank", order_action: null, order_id: w.orderB });
      const [accruals] = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from payout_accruals where order_id = ${w.orderB}`,
      );
      expect(accruals.n).toBe("0");
    });
  });

  it("turns a paid order back to waiting when the bank sends part of the money back", async () => {
    await inWorld(async (tx, w) => {
      const { pix, txid } = await finishB(tx, w);
      const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
      const booked = await bookPix(tx, ctx, paid, webhook);
      expect(booked).toMatchObject({ kind: "booked", orderStatus: "paid" });
      const again = await bookPix(tx, ctx, { ...paid, refunds: [devolvido("D5", 10_000)] }, webhook);
      expect(again).toMatchObject({
        kind: "duplicate",
        orderStatus: "partially_paid",
        refundsBooked: { count: 1, cents: 10_000, undecided: 1, clashes: 0 },
      });
      const [order] = await rows<{ status: string; paid_at: Date | null }>(
        tx,
        sql`select status, paid_at from orders where id = ${w.orderB}`,
      );
      expect(order).toEqual({ status: "partially_paid", paid_at: null });
      const [refund] = await refundsOf(tx, booked.paymentId);
      expect(refund).toMatchObject({ order_action: null, order_id: w.orderB });
      expect((await minusLinesOf(tx, booked.paymentId))[0]).toMatchObject({
        amount_cents: "-10000",
        order_id: w.orderB,
      });
    });
  });

  it("keeps an order marked paid by the owner paid, and money above the order needs no decision", async () => {
    await inWorld(async (tx, w) => {
      const { pix, txid } = await finishB(tx, w);
      const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva", amountCents: 50_000 });
      const booked = await bookPix(tx, ctx, paid, webhook);
      expect(booked).toMatchObject({ orderStatus: "paid", confirmedCents: 50_000 });
      // Money above the order's R$ 450,00 went back: nothing to decide, the order stays paid.
      const above = await bookPix(tx, ctx, { ...paid, refunds: [devolvido("D6", 5_000)] }, webhook);
      expect(above).toMatchObject({ refundsBooked: { count: 1, undecided: 0 } });
      expect(above).not.toHaveProperty("orderStatus");
      expect((await refundsOf(tx, booked.paymentId))[0]).toMatchObject({ order_action: "none" });
      // The owner's mark keeps the order paid while its money falls below the amount.
      await asOwner(tx, () =>
        tx.execute(
          sql`update orders set paid_override_by = (select id from users where role = 'owner' limit 1),
                     paid_override_reason = 'Cliente pagou o resto em dinheiro' where id = ${w.orderB}`,
        ),
      );
      const below = await bookPix(
        tx,
        ctx,
        { ...paid, refunds: [devolvido("D6", 5_000), devolvido("D7", 20_000)] },
        webhook,
      );
      expect(below).toMatchObject({ refundsBooked: { count: 1, cents: 20_000, undecided: 1 } });
      expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
    });
  });

  it("keeps a bank refund that the payment's refunds leave no room for as a clash, tells the owner once and books the rest", async () => {
    await inWorld(async (tx, w) => {
      const { pix, txid } = await finishB(tx, w);
      const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
      const first = await bookPix(tx, ctx, paid, webhook);
      // The bank already gave R$ 100,00 back (booked), then reports R$ 400,00 (no room left beside
      // it) and R$ 150,00 (room left). No refund was typed, so nothing waits for the owner's word.
      await bookPix(tx, ctx, { ...paid, refunds: [devolvido("D7", 10_000)] }, webhook);
      const both = {
        ...paid,
        refunds: [devolvido("D7", 10_000), devolvido("D8", 40_000), devolvido("D9", 15_000)],
      };
      expect(await bookPix(tx, ctx, both, webhook)).toMatchObject({
        refundsBooked: { count: 1, cents: 15_000, clashes: 1 },
      });
      expect(await bookPix(tx, ctx, both, webhook)).toEqual({
        kind: "duplicate",
        paymentId: first.paymentId,
        refundsReported: 0,
        refundCentsReported: 0,
      });
      expect((await refundsOf(tx, first.paymentId)).map((r) => [r.source, r.bank_refund_id])).toEqual([
        ["bank", "D7"],
        ["bank", "D9"],
      ]);
      const clashes = await rows<{
        bank_refund_id: string;
        amount_cents: string;
        live_refunds_cents: string;
        resolved_at: Date | null;
      }>(
        tx,
        sql`select bank_refund_id, amount_cents, live_refunds_cents, resolved_at from payment_refund_clashes
            where payment_id = ${first.paymentId}`,
      );
      expect(clashes).toEqual([
        { bank_refund_id: "D8", amount_cents: "40000", live_refunds_cents: "10000", resolved_at: null },
      ]);
      const journal = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events
            where action = 'refund_reported' and entity_id = ${first.paymentId} and diff->'after'->>'clash' = 'true'`,
      );
      expect(journal).toHaveLength(1);
      expect(journal[0]!.summary_ru).toContain("возвраты по этому платежу уже R$ 100,00");
      const [order] = await rows<{ number: number }>(
        tx,
        sql`select number from orders where id = ${w.orderB}`,
      );
      const label = `#${String(order!.number).padStart(4, "0")}`;
      const alerts = await rows<{ text: string; urgent: boolean }>(
        tx,
        sql`select texts ->> 'ru' as text, urgent from notification_outbox
            where event_type = 'pixAttention' and entity_id like ${`${first.paymentId}:clash:%`}`,
      );
      expect(alerts).toEqual([
        {
          text: `Casa Prumo: банк вернул R$ 400,00 по Pix на R$ 450,00, заказ ${label}, а возвраты по этому платежу уже R$ 100,00: проверьте. Если вы уже записали этот возврат вручную, отметьте в возврате, что это он: второй раз он не запишется. Если ваша запись ошибочная, отмените её: панель сразу запишет возврат банка.`,
          urgent: true,
        },
      ]);
      expect(await orderStatusOf(tx, w.orderB)).toBe("partially_paid");
    });
  });

  /** The bank's own record of `pix` with `devolucoes`, read as `GET /pix/{e2eid}` returns it. */
  const fromBank = (pix: ReceivedPix, devolucoes: { id: string; cents: number; status: string }[]) => {
    const read = parseReceivedPix({
      endToEndId: pix.e2eId,
      ...(pix.txid && { txid: pix.txid }),
      valor: (pix.amountCents / 100).toFixed(2),
      chave: pix.pixKey,
      horario: pix.paidAt.toISOString(),
      devolucoes: devolucoes.map((d) => ({ id: d.id, valor: (d.cents / 100).toFixed(2), status: d.status })),
    });
    if (!read) throw new Error("the bank's record was not read");
    return read;
  };

  it("books the devolução made after a failed one of the whole Pix, on a known and a first-seen Pix (review V1)", async () => {
    await inWorld(async (tx, w) => {
      const { pix, txid } = await finishB(tx, w);
      const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
      const booked = await bookPix(tx, ctx, paid, webhook);
      const known = fromBank(paid, [
        { id: "DF1", cents: 45_000, status: "NAO_REALIZADO" },
        { id: "DF2", cents: 45_000, status: "DEVOLVIDO" },
      ]);
      expect(await bookPix(tx, ctx, known, reconcile)).toMatchObject({
        orderStatus: "awaiting_payment",
        refundsBooked: { count: 1, cents: 45_000, undecided: 1 },
      });
      expect((await refundsOf(tx, booked.paymentId)).map((r) => r.bank_refund_id)).toEqual(["DF2"]);

      const stray = strayPix();
      const firstSeen = fromBank(stray, [
        { id: "DF3", cents: 12_345, status: "NAO_REALIZADO" },
        { id: "DF4", cents: 12_345, status: "DEVOLVIDO" },
      ]);
      const outcome = await bookPix(tx, ctx, firstSeen, reconcile);
      expect(outcome).toMatchObject({ kind: "unmatched", refundsBooked: { count: 1, cents: 12_345 } });
      expect((await refundsOf(tx, outcome.paymentId)).map((r) => r.bank_refund_id)).toEqual(["DF4"]);
    });
  });

  it("books the same devolução id on two Pix, each once (review V2)", async () => {
    await inWorld(async (tx) => {
      const one = strayPix();
      const two = strayPix();
      const a = await bookPix(tx, ctx, one, webhook);
      const b = await bookPix(tx, ctx, two, webhook);
      for (const [pix, id] of [
        [one, a.paymentId],
        [two, b.paymentId],
      ] as const) {
        expect(
          await bookPix(tx, ctx, { ...pix, refunds: [devolvido("SAME1", 1_000)] }, webhook),
        ).toMatchObject({
          refundsBooked: { count: 1, cents: 1_000 },
        });
        expect((await refundsOf(tx, id)).map((r) => r.bank_refund_id)).toEqual(["SAME1"]);
      }
    });
  });

  it("never dates a refund before its Pix nor after now", async () => {
    await inWorld(async (tx) => {
      const pix = strayPix();
      const first = await bookPix(tx, ctx, pix, webhook);
      const before = new Date(pix.paidAt.getTime() - 86_400_000);
      const after = new Date(Date.now() + 86_400_000);
      await bookPix(
        tx,
        ctx,
        { ...pix, refunds: [devolvido("DA", 100, before), devolvido("DB", 100, after)] },
        webhook,
      );
      const [a, b] = await refundsOf(tx, first.paymentId);
      expect(new Date(a.refunded_at).getTime()).toBe(pix.paidAt.getTime());
      expect(new Date(b.refunded_at).getTime()).toBeLessThanOrEqual(Date.now());
    });
  });

  describe("a clash read again (S1d-2)", () => {
    const owner = async (tx: DbExecutor) =>
      (await rows<{ id: string }>(tx, sql`select id from users where role = 'owner' limit 1`))[0]!.id;
    const asOwnerCtx = (id: string) =>
      ({ actorType: "user", actorId: id, actorRole: "owner", channel: "web" }) as const;

    /** B's order paid by Pix, the owner's typed refund of R$ 300,00, then the bank's own devolução of it. */
    async function clashed(tx: DbExecutor, w: World, method: "pix" | "cash" = "pix") {
      const store = createMemoryPixStore();
      const ownerId = await owner(tx);
      const { pix, txid } = await finishB(tx, w, store);
      const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
      const first = await bookPix(tx, ctx, paid, webhook);
      await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
        recordRefund(inner, audit, pix, ownerId, {
          paymentId: first.paymentId,
          amountCents: 30_000,
          expectedRefundableCents: 45_000,
          method,
          refundedOn: localDate(new Date()),
          reason: "Cliente pediu de volta",
          orderAction: "await_payment",
        }),
      );
      const refunded = { ...store.getPix(paid.e2eId)!, refunds: [devolvido("D10", 30_000)] };
      store.putPix(refunded);
      expect(await bookPix(tx, ctx, refunded, webhook)).toMatchObject({ refundsBooked: { clashes: 1 } });
      const [typed] = (await refundsOf(tx, first.paymentId)).filter((r) => r.source === "owner");
      const cancel = (provider: PixProvider) =>
        withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          cancelRefund(inner, audit, provider, ownerId, {
            refundId: typed!.id,
            reason: "Devolução feita no app do banco",
            expectedAmountCents: 30_000,
          }),
        );
      return { pix, store, paid, paymentId: first.paymentId, typedId: typed!.id, cancel };
    }

    const clashOf = (tx: DbExecutor, paymentId: string) =>
      rows<{ resolved_at: Date | null; resolved_refund_id: string | null }>(
        tx,
        sql`select resolved_at, resolved_refund_id from payment_refund_clashes where payment_id = ${paymentId}`,
      );

    it("books the bank's refund at once when the owner cancels the typed one", async () => {
      await inWorld(async (tx, w) => {
        const { pix, paymentId, cancel } = await clashed(tx, w);
        const cancelled = await cancel(pix);
        expect(cancelled.clash).toMatchObject({
          bankAnswered: true,
          booked: 1,
          bookedCents: 30_000,
          stillWaiting: 0,
        });
        expect(cancelled).toMatchObject({ orderStatus: "partially_paid", receivedCents: 15_000 });
        const live = (await refundsOf(tx, paymentId)).map((r) => [
          r.source,
          r.bank_refund_id,
          r.order_action,
        ]);
        expect(live).toEqual(
          expect.arrayContaining([
            ["owner", null, "await_payment"],
            ["bank", "D10", null],
          ]),
        );
        const [clash] = await clashOf(tx, paymentId);
        const bank = (await refundsOf(tx, paymentId)).find((r) => r.source === "bank")!;
        expect(clash).toMatchObject({ resolved_refund_id: bank.id });
        expect(cancelled.clash!.lastRefundId).toBe(bank.id);
        expect(clash!.resolved_at).not.toBeNull();
        expect(await orderStatusOf(tx, w.orderB)).toBe("partially_paid");
      });
    });

    it("names the bank's refund on the overpayment when it takes a paid order below its amount (review)", async () => {
      await inWorld(async (tx, w) => {
        const store = createMemoryPixStore();
        const ownerId = await owner(tx);
        await asOwner(tx, () =>
          tx.execute(
            sql`insert into pay_models (user_id, type, params, effective_from)
                values (${w.installerB}, 'pct_of_job'::pay_model_type, ${JSON.stringify({ share_bp: 4000 })}::jsonb, ${localDate(new Date())})`,
          ),
        );
        const { pix, txid } = await finishB(tx, w, store);
        const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
        const first = await bookPix(tx, ctx, paid, webhook);
        const [payout] = await rows<{ id: string; amount_cents: string }>(
          tx,
          sql`select p.id, p.amount_cents from payouts p join payout_accruals a on a.payout_id = p.id
              where a.order_id = ${w.orderB}`,
        );
        await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          payInstallerPayout(inner, audit, ownerId, {
            payoutId: payout!.id,
            expectedAmountCents: Number(payout!.amount_cents),
            method: "pix",
            paidOn: localDate(new Date()),
          }),
        );
        // The owner types R$ 50,00 back on the Pix, the client pays it again in cash: paid, R$ 450,00.
        const typed = await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          recordRefund(inner, audit, pix, ownerId, {
            paymentId: first.paymentId,
            amountCents: 5_000,
            expectedRefundableCents: 45_000,
            method: "pix",
            refundedOn: localDate(new Date()),
            reason: "Cliente pediu de volta",
            orderAction: "await_payment",
          }),
        );
        await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          recordManualPayment(inner, audit, pix, ownerId, {
            orderId: w.orderB,
            draft: { method: "cash", amount: "50,00", date: localDate(new Date()), note: "" },
            expectedDueCents: 5_000,
          }),
        );
        expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
        // The bank gives the whole Pix back: it does not fit beside the typed R$ 50,00.
        const refunded = { ...store.getPix(paid.e2eId)!, refunds: [devolvido("D20", 45_000)] };
        store.putPix(refunded);
        expect(await bookPix(tx, ctx, refunded, webhook)).toMatchObject({ refundsBooked: { clashes: 1 } });
        const cancelled = await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          cancelRefund(inner, audit, pix, ownerId, {
            refundId: typed.refundId,
            reason: "Devolução feita no app do banco",
            expectedAmountCents: 5_000,
          }),
        );
        const bank = (await refundsOf(tx, first.paymentId)).find((r) => r.source === "bank")!;
        expect(cancelled).toMatchObject({ receivedCents: 5_000, clash: { lastRefundId: bank.id } });
        expect(await orderStatusOf(tx, w.orderB)).not.toBe("paid");
        // The typed refund's own overpayment closed when the cash paid the order again; the open one is the bank's.
        const over = await rows<{ kind: string; refund_id: string | null }>(
          tx,
          sql`select kind, refund_id from overpayments where order_id = ${w.orderB} and status = 'open'`,
        );
        expect(over).toEqual([{ kind: "installer", refund_id: bank.id }]);
      });
    });

    const match = (tx: DbExecutor, actorId: string, clashId: string, refundId: string, cents: number) =>
      withAudit(tx, asOwnerCtx(actorId), (inner, audit) =>
        matchClash(inner, audit, actorId, { clashId, refundId, expectedAmountCents: cents }),
      );
    const matchCode = (attempt: Promise<unknown>) =>
      attempt.then(
        () => "ok",
        (error: unknown) => (error instanceof RefundError ? error.code : String(error)),
      );
    const clashRowsOf = (tx: DbExecutor, paymentId: string) =>
      rows<{
        id: string;
        resolved_at: Date | null;
        resolved_refund_id: string | null;
        bank_refund_id: string;
      }>(
        tx,
        sql`select id, resolved_at, resolved_refund_id, bank_refund_id from payment_refund_clashes
            where payment_id = ${paymentId} order by detected_at, id`,
      );

    it("clears the clash of an order closed with the refund the owner typed for it, once (S1d-5)", async () => {
      await inWorld(async (tx, w) => {
        const store = createMemoryPixStore();
        const ownerId = await owner(tx);
        const { pix, txid } = await finishB(tx, w, store);
        const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
        const first = await bookPix(tx, ctx, paid, webhook);
        const typed = await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          recordRefund(inner, audit, pix, ownerId, {
            paymentId: first.paymentId,
            amountCents: 45_000,
            expectedRefundableCents: 45_000,
            method: "pix",
            refundedOn: localDate(new Date()),
            reason: "Cliente desistiu do serviço",
            orderAction: "close_order",
            lostReason: "too_expensive",
          }),
        );
        const refunded = { ...store.getPix(paid.e2eId)!, refunds: [devolvido("D30", 45_000)] };
        store.putPix(refunded);
        expect(await bookPix(tx, ctx, refunded, webhook)).toMatchObject({ refundsBooked: { clashes: 1 } });
        const [clash] = await clashRowsOf(tx, first.paymentId);
        // The typed refund closed the order: it cannot be cancelled, so it is matched.
        const cancelled = withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          cancelRefund(inner, audit, pix, ownerId, {
            refundId: typed.refundId,
            reason: "Devolução feita no app do banco",
            expectedAmountCents: 45_000,
          }),
        );
        expect(await matchCode(cancelled)).toBe("NOT_CANCELLABLE");
        const status = await orderStatusOf(tx, w.orderB);
        const books = (await checkBooks(tx)).byKind;
        expect(await match(tx, ownerId, clash!.id, typed.refundId, 45_000)).toMatchObject({
          clashId: clash!.id,
          refundId: typed.refundId,
          amountCents: 45_000,
        });
        expect((await clashRowsOf(tx, first.paymentId))[0]).toMatchObject({
          resolved_refund_id: typed.refundId,
        });
        // Read again by the webhook and the reconcile run: nothing booked, no new clash, nothing changes.
        expect(await bookPix(tx, ctx, refunded, webhook)).toMatchObject({ kind: "duplicate" });
        await bookPix(tx, ctx, refunded, reconcile);
        expect(await clashRowsOf(tx, first.paymentId)).toHaveLength(1);
        expect((await refundsOf(tx, first.paymentId)).map((r) => r.source)).toEqual(["owner"]);
        expect(await orderStatusOf(tx, w.orderB)).toBe(status);
        expect((await checkBooks(tx)).byKind).toEqual(books);
        // Seven days later the nightly check lists no clash.
        await asOwner(tx, () =>
          tx.execute(sql`update payment_refund_clashes set detected_at = now() - interval '8 days'`),
        );
        expect((await checkBooks(tx)).byKind.refund_clash ?? 0).toBe(0);
        const journal = await rows<{ summary_ru: string; actor_id: string | null }>(
          tx,
          sql`select summary_ru, actor_id from audit_events
              where entity_type = 'payment_refund_clash' and entity_id = ${clash!.id}`,
        );
        expect(journal).toEqual([
          { summary_ru: expect.stringContaining("записанный вручную"), actor_id: ownerId },
        ]);
        // Done once: the clash is no longer open.
        expect(await matchCode(match(tx, ownerId, clash!.id, typed.refundId, 45_000))).toBe("STALE");
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("opens a matched clash again when its typed refund is cancelled, and books the bank's (S1d-5)", async () => {
      await inWorld(async (tx, w) => {
        const { pix, paymentId, cancel } = await clashed(tx, w);
        const ownerId = await owner(tx);
        const [clash] = await clashRowsOf(tx, paymentId);
        const typed = (await refundsOf(tx, paymentId)).find((r) => r.source === "owner")!;
        await match(tx, ownerId, clash!.id, typed.id, 30_000);
        const cancelled = await cancel(pix);
        expect(cancelled.clash).toMatchObject({ booked: 1, bookedCents: 30_000, stillWaiting: 0 });
        const bank = (await refundsOf(tx, paymentId)).find((r) => r.source === "bank")!;
        expect((await clashRowsOf(tx, paymentId))[0]).toMatchObject({ resolved_refund_id: bank.id });
        expect(cancelled).toMatchObject({ orderStatus: "partially_paid", receivedCents: 15_000 });
        const summaries = (
          await rows<{ summary_ru: string }>(
            tx,
            sql`select summary_ru from audit_events where entity_type = 'payment_refund_clash'
                and entity_id = ${clash!.id} order by occurred_at, id`,
          )
        ).map((r) => r.summary_ru);
        expect(summaries).toEqual([
          expect.stringContaining("записанный вручную"),
          expect.stringContaining("снова ждёт"),
          expect.stringContaining("теперь сходится"),
        ]);
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("matches a refund typed with another method only when the owner says it went back by Pix (review F1)", async () => {
      await inWorld(async (tx, w) => {
        const { paymentId, typedId } = await clashed(tx, w, "cash");
        const ownerId = await owner(tx);
        const [clash] = await clashRowsOf(tx, paymentId);
        // Typed as cash and matched as is: refused, nothing changes.
        expect(await matchCode(match(tx, ownerId, clash!.id, typedId, 30_000))).toBe("NOT_MATCHABLE");
        expect((await clashRowsOf(tx, paymentId))[0]).toMatchObject({ resolved_at: null });
        // The owner says it went back by Pix: matched, and the refund and its books line say Pix.
        await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          matchClash(inner, audit, ownerId, {
            clashId: clash!.id,
            refundId: typedId,
            expectedAmountCents: 30_000,
            wasPix: true,
          }),
        );
        expect((await clashRowsOf(tx, paymentId))[0]).toMatchObject({ resolved_refund_id: typedId });
        const [line] = await rows<{ method: string; description: string; refund_method: string }>(
          tx,
          sql`select l.method, l.description, r.method as refund_method from ledger_entries l
              join payment_refunds r on r.id = l.refund_id where r.id = ${typedId} and l.deleted_at is null`,
        );
        expect(line).toMatchObject({ method: "pix", refund_method: "pix" });
        expect(line!.description).toMatch(/· Pix из банка$/);
        const journal = await rows<{ entity_type: string; diff: { before: { method: string } } }>(
          tx,
          sql`select entity_type, diff from audit_events where action = 'update'
              and entity_type in ('payment_refund', 'ledger_entry') and diff->'after'->>'method' = 'pix'`,
        );
        expect(journal.map((j) => [j.entity_type, j.diff.before.method]).sort()).toEqual([
          ["ledger_entry", "cash"],
          ["payment_refund", "cash"],
        ]);
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("refuses another amount, a refund already used up, a cancelled one, another payment's and anyone but the owner (review F2)", async () => {
      await inWorld(async (tx, w) => {
        const { pix, store, paid, paymentId, typedId } = await clashed(tx, w);
        const ownerId = await owner(tx);
        // A second devolução of R$ 300,00: also a clash (the live R$ 300,00 leave no room for it).
        const twice = {
          ...store.getPix(paid.e2eId)!,
          refunds: [devolvido("D10", 30_000), devolvido("D11", 30_000)],
        };
        store.putPix(twice);
        expect(await bookPix(tx, ctx, twice, webhook)).toMatchObject({ refundsBooked: { clashes: 1 } });
        const [first, second] = await clashRowsOf(tx, paymentId);
        const [manager] = await rows<{ id: string }>(
          tx,
          sql`insert into users (name, email, role, status)
              values ('Gerente', 'gerente.s1d5@test.example', 'manager', 'active') returning id`,
        );
        expect(await matchCode(match(tx, manager!.id, first!.id, typedId, 30_000))).toBe("FORBIDDEN");
        expect(await matchCode(match(tx, ownerId, first!.id, typedId, 29_999))).toBe("STALE");
        // A Pix refund of another amount: R$ 100,00 typed, the bank's R$ 300,00.
        const small = await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          recordRefund(inner, audit, pix, ownerId, {
            paymentId,
            amountCents: 10_000,
            expectedRefundableCents: 15_000,
            method: "pix",
            refundedOn: localDate(new Date()),
            reason: "Desconto combinado",
            orderAction: "await_payment",
          }),
        );
        expect(await matchCode(match(tx, ownerId, first!.id, small.refundId, 30_000))).toBe("NOT_MATCHABLE");
        // A cancelled refund.
        await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          cancelRefund(inner, audit, pix, ownerId, {
            refundId: small.refundId,
            reason: "Digitado por engano",
            expectedAmountCents: 10_000,
          }),
        );
        expect(await matchCode(match(tx, ownerId, first!.id, small.refundId, 10_000))).toBe("STALE");
        // Another payment's refund.
        const other = await bookPix(tx, ctx, strayPix({ refunds: [devolvido("DX1", 1_000)] }), webhook);
        const [otherRefund] = await refundsOf(tx, other.paymentId);
        expect(await matchCode(match(tx, ownerId, first!.id, otherRefund!.id, 30_000))).toBe("NOT_FOUND");
        // The typed R$ 300,00 is one devolução of R$ 300,00, not two.
        expect(await matchCode(match(tx, ownerId, first!.id, typedId, 30_000))).toBe("ok");
        expect(await matchCode(match(tx, ownerId, second!.id, typedId, 30_000))).toBe("NOT_MATCHABLE");
        expect((await clashRowsOf(tx, paymentId))[1]).toMatchObject({ resolved_at: null });
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("matches two devoluções to one refund typed whole (review G2)", async () => {
      await inWorld(async (tx, w) => {
        const store = createMemoryPixStore();
        const ownerId = await owner(tx);
        const { pix, txid } = await finishB(tx, w, store);
        const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
        const first = await bookPix(tx, ctx, paid, webhook);
        const typed = await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          recordRefund(inner, audit, pix, ownerId, {
            paymentId: first.paymentId,
            amountCents: 45_000,
            expectedRefundableCents: 45_000,
            method: "pix",
            refundedOn: localDate(new Date()),
            reason: "Cliente desistiu do serviço",
            orderAction: "close_order",
            lostReason: "too_expensive",
          }),
        );
        const refunded = {
          ...store.getPix(paid.e2eId)!,
          refunds: [devolvido("D40", 20_000), devolvido("D41", 25_000)],
        };
        store.putPix(refunded);
        expect(await bookPix(tx, ctx, refunded, webhook)).toMatchObject({ refundsBooked: { clashes: 2 } });
        const clashes = await clashRowsOf(tx, first.paymentId);
        const byId = new Map(clashes.map((c) => [c.bank_refund_id, c.id]));
        expect(await matchCode(match(tx, ownerId, byId.get("D40")!, typed.refundId, 20_000))).toBe("ok");
        expect(await matchCode(match(tx, ownerId, byId.get("D41")!, typed.refundId, 25_000))).toBe("ok");
        await bookPix(tx, ctx, refunded, reconcile);
        expect((await refundsOf(tx, first.paymentId)).map((r) => r.source)).toEqual(["owner"]);
        expect(await clashRowsOf(tx, first.paymentId)).toHaveLength(2);
        expect(
          (await clashRowsOf(tx, first.paymentId)).every((c) => c.resolved_refund_id === typed.refundId),
        ).toBe(true);
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    describe("a devolução of a typed refund's amount (review G1)", () => {
      /** B paid by Pix; the owner types R$ 50,00 back by Pix and lowers the order (R$ 400,00, paid). */
      async function reduced(tx: DbExecutor, w: World) {
        const store = createMemoryPixStore();
        const ownerId = await owner(tx);
        const { pix, txid } = await finishB(tx, w, store);
        const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
        const first = await bookPix(tx, ctx, paid, webhook);
        const typed = await withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
          recordRefund(inner, audit, pix, ownerId, {
            paymentId: first.paymentId,
            amountCents: 5_000,
            expectedRefundableCents: 45_000,
            method: "pix",
            refundedOn: localDate(new Date()),
            reason: "Desconto pelo atraso",
            orderAction: "reduce_amount",
          }),
        );
        expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
        const refunded = { ...store.getPix(paid.e2eId)!, refunds: [devolvido("D50", 5_000)] };
        store.putPix(refunded);
        return { pix, refunded, ownerId, paymentId: first.paymentId, typedId: typed.refundId };
      }

      it("waits for the owner instead of booking the money twice, then is matched", async () => {
        await inWorld(async (tx, w) => {
          const { refunded, ownerId, paymentId, typedId } = await reduced(tx, w);
          const books = (await checkBooks(tx)).byKind;
          expect(await bookPix(tx, ctx, refunded, webhook)).toMatchObject({ refundsBooked: { clashes: 1 } });
          await bookPix(tx, ctx, refunded, reconcile);
          expect((await refundsOf(tx, paymentId)).map((r) => r.source)).toEqual(["owner"]);
          expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
          expect((await checkBooks(tx)).byKind).toEqual(books);
          const [held] = await clashRowsOf(tx, paymentId);
          const notes = await rows<{ text: string }>(
            tx,
            sql`select texts ->> 'ru' as text from notification_outbox
                where event_type = 'pixAttention' and entity_id like ${`${paymentId}:clash:%`}`,
          );
          expect(notes).toHaveLength(1);
          expect(notes[0]!.text).toContain("записали вручную возврат на R$ 50,00");
          expect(await matchCode(match(tx, ownerId, held!.id, typedId, 5_000))).toBe("ok");
          await bookPix(tx, ctx, refunded, reconcile);
          expect((await refundsOf(tx, paymentId)).map((r) => r.source)).toEqual(["owner"]);
          expect(await clashRowsOf(tx, paymentId)).toHaveLength(1);
          await tx.execute(sql`set constraints all immediate`);
        });
      });

      it("holds two devoluções that are parts of the typed refund, and both are matched to it (review G3)", async () => {
        await inWorld(async (tx, w) => {
          const { refunded, ownerId, paymentId, typedId } = await reduced(tx, w);
          const parts = { ...refunded, refunds: [devolvido("D51", 2_000), devolvido("D52", 3_000)] };
          expect(await bookPix(tx, ctx, parts, webhook)).toMatchObject({ refundsBooked: { clashes: 2 } });
          expect((await refundsOf(tx, paymentId)).map((r) => r.source)).toEqual(["owner"]);
          const byId = new Map((await clashRowsOf(tx, paymentId)).map((c) => [c.bank_refund_id, c.id]));
          expect(await matchCode(match(tx, ownerId, byId.get("D51")!, typedId, 2_000))).toBe("ok");
          expect(await matchCode(match(tx, ownerId, byId.get("D52")!, typedId, 3_000))).toBe("ok");
          await bookPix(tx, ctx, parts, reconcile);
          expect((await refundsOf(tx, paymentId)).map((r) => r.source)).toEqual(["owner"]);
          expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
          // The typed R$ 50,00 is used up: a third devolução is other money and is booked.
          const more = { ...parts, refunds: [...parts.refunds, devolvido("D53", 1_000)] };
          await bookPix(tx, ctx, more, webhook);
          expect((await refundsOf(tx, paymentId)).filter((r) => r.source === "bank")).toHaveLength(1);
          await tx.execute(sql`set constraints all immediate`);
        });
      });

      it("names the typed refund whose unmatched part is exactly the devolução, before an older bigger one (review G4)", async () => {
        await inWorld(async (tx, w) => {
          const store = createMemoryPixStore();
          const ownerId = await owner(tx);
          const { pix, txid } = await finishB(tx, w, store);
          const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
          const first = await bookPix(tx, ctx, paid, webhook);
          const typeBack = (cents: number, refundable: number, reason: string) =>
            withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
              recordRefund(inner, audit, pix, ownerId, {
                paymentId: first.paymentId,
                amountCents: cents,
                expectedRefundableCents: refundable,
                method: "pix",
                refundedOn: localDate(new Date()),
                reason,
                orderAction: "await_payment",
              }),
            );
          const big = await typeBack(20_000, 45_000, "Parte do serviço cancelada");
          const small = await typeBack(5_000, 25_000, "Desconto pelo atraso");
          const refunded = { ...store.getPix(paid.e2eId)!, refunds: [devolvido("D60", 5_000)] };
          store.putPix(refunded);
          expect(await bookPix(tx, ctx, refunded, webhook)).toMatchObject({ refundsBooked: { clashes: 1 } });
          const [journal] = await rows<{
            diff: { after: { sameAmountAsRefundId: string; otherTypedRefunds: number } };
          }>(
            tx,
            sql`select diff from audit_events where action = 'refund_reported' and entity_id = ${first.paymentId}
                and diff->'after'->>'clash' = 'true'`,
          );
          expect(journal!.diff.after).toMatchObject({
            sameAmountAsRefundId: small.refundId,
            otherTypedRefunds: 1,
          });
          expect(journal!.diff.after.sameAmountAsRefundId).not.toBe(big.refundId);
          const [note] = await rows<{ text: string }>(
            tx,
            sql`select texts ->> 'ru' as text from notification_outbox
                where event_type = 'pixAttention' and entity_id like ${`${first.paymentId}:clash:%`}`,
          );
          expect(note!.text).toContain("записали вручную возврат на R$ 50,00");
          expect(note!.text).toContain("или другой ваш возврат по этому платежу");
          await tx.execute(sql`set constraints all immediate`);
        });
      });

      it("is booked when the owner says it is other money", async () => {
        await inWorld(async (tx, w) => {
          const { refunded, ownerId, paymentId } = await reduced(tx, w);
          await bookPix(tx, ctx, refunded, webhook);
          const [held] = await clashRowsOf(tx, paymentId);
          const store = createMemoryPixStore();
          store.putPix(refunded);
          const other = (provider: PixProvider, cents = 5_000) =>
            withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
              bookClashAsOther(inner, audit, provider, ownerId, {
                clashId: held!.id,
                expectedAmountCents: cents,
              }),
            );
          const silent: PixProvider = Object.assign(
            Object.create(new InterMockAdapter({ webhookSecret: "", store })) as PixProvider,
            {
              getReceivedPix: async () => {
                throw new Error("timeout");
              },
            },
          );
          expect(await matchCode(other(silent))).toBe("PIX_UNAVAILABLE");
          expect(await matchCode(other(new InterMockAdapter({ webhookSecret: "", store }), 4_999))).toBe(
            "STALE",
          );
          const done = await other(new InterMockAdapter({ webhookSecret: "", store }));
          const bank = (await refundsOf(tx, paymentId)).find((r) => r.source === "bank")!;
          expect(done).toMatchObject({ booked: true, refundId: bank.id, receivedCents: 35_000 });
          expect(done.orderStatus).not.toBe("paid");
          expect((await clashRowsOf(tx, paymentId))[0]).toMatchObject({ resolved_refund_id: bank.id });
          await bookPix(tx, ctx, refunded, reconcile);
          expect((await refundsOf(tx, paymentId)).filter((r) => r.source === "bank")).toHaveLength(1);
          await tx.execute(sql`set constraints all immediate`);
        });
      });
    });

    it("keeps the clash when the bank does not answer, and the reconcile run books it later", async () => {
      await inWorld(async (tx, w) => {
        const { pix, paymentId, cancel } = await clashed(tx, w);
        const silent: PixProvider = Object.assign(Object.create(pix) as PixProvider, {
          getReceivedPix: async () => {
            throw new Error("timeout");
          },
        });
        const cancelled = await cancel(silent);
        expect(cancelled.clash).toEqual({
          bankAnswered: false,
          booked: 0,
          bookedCents: 0,
          stillWaiting: 1,
          lastRefundId: null,
        });
        expect(cancelled).toMatchObject({ orderStatus: "paid", receivedCents: 45_000 });
        expect((await clashOf(tx, paymentId))[0]).toMatchObject({ resolved_at: null });
        const note = await rows<{ summary_ru: string }>(
          tx,
          sql`select summary_ru from audit_events where action = 'refund_reported' and entity_id = ${paymentId}
              and diff->'after'->>'reread' = 'no_answer'`,
        );
        expect(note[0]!.summary_ru).toContain("банк не ответил, попробуем снова");

        // The next reconcile lists nothing in its window, but reads the waiting clash's Pix by its id.
        const empty: PixProvider = Object.assign(Object.create(pix) as PixProvider, {
          listReceivedPix: async () => ({ payments: [], page: 0, pageCount: 1 }),
        });
        const run1 = await reconcileReceivedPix(
          tx,
          empty,
          reconcileWindow(new Date(Date.now() + 1000), null),
        );
        expect(run1.clashesReread).toEqual({ read: 1, unanswered: 0 });
        expect(run1.booked.map((b) => b.outcome)).toEqual([
          expect.objectContaining({
            kind: "duplicate",
            refundsBooked: expect.objectContaining({ count: 1 }),
          }),
        ]);
        expect((await clashOf(tx, paymentId))[0]!.resolved_at).not.toBeNull();
        expect(await orderStatusOf(tx, w.orderB)).toBe("partially_paid");
        const run2 = await reconcileReceivedPix(
          tx,
          empty,
          reconcileWindow(new Date(Date.now() + 1000), null),
        );
        expect(run2.clashesReread).toEqual({ read: 0, unanswered: 0 });
      });
    });

    it("reads an old clash once a day, the least recently tried first (review V5)", async () => {
      await inWorld(async (tx, w) => {
        const { pix, paymentId } = await clashed(tx, w);
        const silent: PixProvider = Object.assign(Object.create(pix) as PixProvider, {
          listReceivedPix: async () => ({ payments: [], page: 0, pageCount: 1 }),
          getReceivedPix: async () => {
            throw new Error("timeout");
          },
        });
        const run = () =>
          reconcileReceivedPix(tx, silent, reconcileWindow(new Date(Date.now() + 1000), null));
        // A recent clash is tried every run.
        expect((await run()).clashesReread).toEqual({ read: 0, unanswered: 1 });
        expect((await run()).clashesReread).toEqual({ read: 0, unanswered: 1 });
        // Waiting more than 7 days and tried just now: not again today.
        await asOwner(tx, () =>
          tx.execute(
            sql`update payment_refund_clashes set detected_at = now() - interval '8 days' where payment_id = ${paymentId}`,
          ),
        );
        expect((await run()).clashesReread).toEqual({ read: 0, unanswered: 0 });
        await asOwner(tx, () =>
          tx.execute(
            sql`update payment_refund_clashes set updated_at = now() - interval '25 hours' where payment_id = ${paymentId}`,
          ),
        );
        expect((await run()).clashesReread).toEqual({ read: 0, unanswered: 1 });
      });
    });
  });

  describe("typed money and the bank's record of it (S1d-6)", () => {
    const ownerOf = async (tx: DbExecutor) =>
      (await rows<{ id: string }>(tx, sql`select id from users where role = 'owner' limit 1`))[0]!.id;
    const ownerCtx = (id: string) =>
      ({ actorType: "user", actorId: id, actorRole: "owner", channel: "web" }) as const;
    const codeOf = (attempt: Promise<unknown>) =>
      attempt.then(
        () => "ok",
        (error: unknown) => (error instanceof RefundError ? error.code : String(error)),
      );
    const clashesOf = (tx: DbExecutor, paymentId: string) =>
      rows<{
        id: string;
        bank_refund_id: string;
        resolved_at: Date | null;
        resolved_refund_id: string | null;
      }>(
        tx,
        sql`select id, bank_refund_id, resolved_at, resolved_refund_id from payment_refund_clashes
            where payment_id = ${paymentId} order by bank_refund_id`,
      );
    const matchesOf = (tx: DbExecutor, clashId: string) =>
      rows<{ refund_id: string; amount_cents: string; released_at: Date | null }>(
        tx,
        sql`select refund_id, amount_cents, released_at from payment_refund_clash_matches
            where clash_id = ${clashId} order by created_at, id`,
      );
    const liveOf = (tx: DbExecutor, paymentId: string) =>
      rows<{ source: string; amount_cents: string; bank_refund_id: string | null }>(
        tx,
        sql`select source, amount_cents, bank_refund_id from payment_refunds
            where payment_id = ${paymentId} and reversed_at is null order by source, amount_cents`,
      );
    const notesOf = (tx: DbExecutor, paymentId: string) =>
      rows<{ text: string }>(
        tx,
        sql`select texts ->> 'ru' as text from notification_outbox
            where event_type = 'pixAttention' and entity_id like ${`${paymentId}:clash:%`}`,
      );

    /** An order of R$ 450,00 paid by Pix (B, or A), with the bank's store and the owner. */
    async function paidByPix(tx: DbExecutor, w: World, which: "A" | "B" = "B") {
      const store = createMemoryPixStore();
      const pix = new InterMockAdapter({ webhookSecret: "", store });
      const installer = which === "A" ? w.installerA : w.installerB;
      const job = which === "A" ? w.jobA : w.jobB;
      const orderId = which === "A" ? w.orderA : w.orderB;
      await readyToFinish(tx, installer, job);
      await run(tx, installer, job, { type: "finish" }, undefined, pix);
      const [charge] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${orderId} and status = 'active'`,
      );
      const { pix: paid } = pix.simulatePayment({ txid: charge!.txid, payerName: "Joana Silva" });
      const first = await bookPix(tx, ctx, paid, webhook);
      const ownerId = await ownerOf(tx);
      const typeBack = async (cents: number, refundable: number, method: "pix" | "cash" = "pix") =>
        (
          await withAudit(tx, ownerCtx(ownerId), (inner, audit) =>
            recordRefund(inner, audit, pix, ownerId, {
              paymentId: first.paymentId,
              amountCents: cents,
              expectedRefundableCents: refundable,
              method,
              refundedOn: localDate(new Date()),
              reason: "Cliente pediu de volta",
              orderAction: "await_payment",
            }),
          )
        ).refundId;
      const bankSays = (refunds: PixRefund[]) => {
        const record = { ...store.getPix(paid.e2eId)!, refunds };
        store.putPix(record);
        return record;
      };
      return { pix, store, paid, paymentId: first.paymentId, orderId, ownerId, typeBack, bankSays };
    }
    const matchIt = (tx: DbExecutor, ownerId: string, request: Parameters<typeof matchClash>[3]) =>
      withAudit(tx, ownerCtx(ownerId), (inner, audit) => matchClash(inner, audit, ownerId, request));
    /** Reads the same bank record again, as the webhook and the reconcile run would. */
    async function readAgain(tx: DbExecutor, record: ReceivedPix, paymentId: string) {
      const before = {
        live: await liveOf(tx, paymentId),
        clashes: (await clashesOf(tx, paymentId)).length,
        notes: (await notesOf(tx, paymentId)).length,
      };
      await bookPix(tx, ctx, record, webhook);
      await bookPix(tx, ctx, record, reconcile);
      expect(await liveOf(tx, paymentId)).toEqual(before.live);
      expect((await clashesOf(tx, paymentId)).length).toBe(before.clashes);
      expect((await notesOf(tx, paymentId)).length).toBe(before.notes);
    }

    it("one typed partial refund: the bank's same money waits, is matched once and read again with nothing new", async () => {
      await inWorld(async (tx, w) => {
        const p = await paidByPix(tx, w);
        const typed = await p.typeBack(10_000, 45_000);
        const books = (await checkBooks(tx)).byKind;
        const record = p.bankSays([devolvido("P1", 10_000)]);
        expect(await bookPix(tx, ctx, record, webhook)).toMatchObject({
          refundsBooked: { count: 0, clashes: 1 },
        });
        expect(await liveOf(tx, p.paymentId)).toEqual([
          { source: "owner", amount_cents: "10000", bank_refund_id: null },
        ]);
        const [clash] = await clashesOf(tx, p.paymentId);
        expect(
          await matchIt(tx, p.ownerId, { clashId: clash!.id, refundId: typed, expectedAmountCents: 10_000 }),
        ).toMatchObject({ parts: [{ refundId: typed, amountCents: 10_000 }], rest: null });
        expect(await matchesOf(tx, clash!.id)).toMatchObject([
          { refund_id: typed, amount_cents: "10000", released_at: null },
        ]);
        await readAgain(tx, record, p.paymentId);
        expect((await checkBooks(tx)).byKind).toEqual(books);
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("a typed part inside a bigger devolução: the typed part is matched, the rest is booked as the bank's, once", async () => {
      await inWorld(async (tx, w) => {
        const p = await paidByPix(tx, w);
        const typed = await p.typeBack(10_000, 45_000);
        const record = p.bankSays([devolvido("P2", 15_000)]);
        expect(await bookPix(tx, ctx, record, webhook)).toMatchObject({
          refundsBooked: { count: 0, clashes: 1 },
        });
        const [note] = await notesOf(tx, p.paymentId);
        expect(note!.text).toContain("Если они входят в этот возврат банка");
        const [clash] = await clashesOf(tx, p.paymentId);
        const request = { clashId: clash!.id, refundId: typed, expectedAmountCents: 15_000 };
        // The typed R$ 100,00 alone is not the R$ 150,00: the owner has to say the rest is other money.
        expect(await codeOf(matchIt(tx, p.ownerId, request))).toBe("NOT_MATCHABLE");
        // S1e-2h: a rest other than the one the screen showed is stale, and nothing is written.
        const asShown = (rest: number) =>
          withAudit(tx, ownerCtx(p.ownerId), (inner, audit) =>
            matchClashAsShown(inner, audit, p.ownerId, { ...request, restIsOther: true }, rest),
          );
        expect(await codeOf(asShown(3_000))).toBe("STALE");
        expect(await matchesOf(tx, clash!.id)).toEqual([]);
        expect(await liveOf(tx, p.paymentId)).toEqual([
          { source: "owner", amount_cents: "10000", bank_refund_id: null },
        ]);
        const done = await asShown(5_000);
        expect(done).toMatchObject({
          parts: [{ refundId: typed, amountCents: 10_000 }],
          rest: { amountCents: 5_000 },
        });
        expect(await liveOf(tx, p.paymentId)).toEqual([
          { source: "bank", amount_cents: "5000", bank_refund_id: "P2" },
          { source: "owner", amount_cents: "10000", bank_refund_id: null },
        ]);
        expect((await clashesOf(tx, p.paymentId))[0]).toMatchObject({
          resolved_refund_id: done.rest!.refundId,
        });
        expect(await orderStatusOf(tx, p.orderId)).toBe("partially_paid");
        // The typed part stands for the bank's money now: it can no longer be cancelled as a mistake.
        const cancel = withAudit(tx, ownerCtx(p.ownerId), (inner, audit) =>
          cancelRefund(inner, audit, p.pix, p.ownerId, {
            refundId: typed,
            reason: "Digitado por engano",
            expectedAmountCents: 10_000,
          }),
        );
        expect(await codeOf(cancel)).toBe("NOT_CANCELLABLE");
        // Finance → Операции (S1e-2h): its minus line has no «Отменить возврат» and says why.
        const ledger = (await asOwner(tx, () => loadFinanceData(tx, new Date(), { payments: true }))).ledger;
        expect(ledger.find((e) => e.refund?.id === typed)?.refund).toMatchObject({
          cancellable: false,
          bankConfirmed: true,
        });
        await readAgain(tx, record, p.paymentId);
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("the owner's list (S1e-2h): two typed refunds the bank returned as one sum, with the bank's day; gone once matched", async () => {
      await inWorld(async (tx, w) => {
        const p = await paidByPix(tx, w);
        const first = await p.typeBack(10_000, 45_000);
        const second = await p.typeBack(5_000, 35_000, "cash");
        const bankDay = new Date(Date.now() - 2 * 86_400_000);
        const record = p.bankSays([devolvido("S1", 15_000, bankDay)]);
        await bookPix(tx, ctx, record, webhook);
        const load = () => asOwner(tx, () => loadFinanceData(tx, new Date(), { payments: true }));
        const [clash] = (await load()).refundClashes!;
        expect(clash).toMatchObject({
          amountCents: 15_000,
          bankRefundedOn: localDate(bankDay),
          candidates: [
            { id: first, amountCents: 10_000, leftCents: 10_000, method: "pix" },
            { id: second, amountCents: 5_000, leftCents: 5_000, method: "cash" },
          ],
        });
        // Both, as the screen sends them: the first, then the others; the cash one went by Pix.
        await matchIt(tx, p.ownerId, {
          clashId: clash!.id,
          refundId: first,
          moreRefundIds: [second],
          expectedAmountCents: 15_000,
          wasPix: true,
        });
        const after = await load();
        expect(after.refundClashes).toEqual([]);
        // Matched with others but with no bank row for a rest: it may still be cancelled (the clash waits again).
        expect(after.ledger.find((e) => e.refund?.id === second)?.refund).toMatchObject({
          cancellable: true,
          bankConfirmed: false,
        });
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("two typed refunds that the bank returns as one sum wait, are matched together, and wait again when one is cancelled", async () => {
      await inWorld(async (tx, w) => {
        const p = await paidByPix(tx, w);
        const twenty = await p.typeBack(2_000, 45_000);
        const thirty = await p.typeBack(3_000, 43_000, "cash");
        const record = p.bankSays([devolvido("S1", 5_000)]);
        expect(await bookPix(tx, ctx, record, webhook)).toMatchObject({
          refundsBooked: { count: 0, clashes: 1 },
        });
        const [journal] = await rows<{
          diff: { after: { typedRefundIds: string[]; typedPartOnly: boolean } };
        }>(
          tx,
          sql`select diff from audit_events where action = 'refund_reported' and entity_id = ${p.paymentId}
              and diff->'after'->>'clash' = 'true'`,
        );
        expect(journal!.diff.after).toMatchObject({ typedRefundIds: [twenty, thirty], typedPartOnly: false });
        expect((await notesOf(tx, p.paymentId))[0]!.text).toContain(
          "2 возврата по этому платежу на R$ 50,00",
        );
        const [clash] = await clashesOf(tx, p.paymentId);
        const one = { clashId: clash!.id, refundId: twenty, expectedAmountCents: 5_000 };
        expect(await codeOf(matchIt(tx, p.ownerId, one))).toBe("NOT_MATCHABLE");
        // The R$ 30,00 was typed as cash: matched only when the owner says it went back by Pix.
        expect(await codeOf(matchIt(tx, p.ownerId, { ...one, moreRefundIds: [thirty] }))).toBe(
          "NOT_MATCHABLE",
        );
        expect(await codeOf(matchIt(tx, p.ownerId, { ...one, moreRefundIds: [twenty] }))).toBe("INVALID");
        const done = await matchIt(tx, p.ownerId, { ...one, moreRefundIds: [thirty], wasPix: true });
        expect(done.parts).toEqual([
          { refundId: twenty, amountCents: 2_000 },
          { refundId: thirty, amountCents: 3_000 },
        ]);
        await readAgain(tx, record, p.paymentId);
        // The R$ 20,00 was a mistake after all: both matches are released and the devolução waits again,
        // because the R$ 30,00 still typed may be in it.
        const store = createMemoryPixStore();
        store.putPix(record);
        await withAudit(tx, ownerCtx(p.ownerId), (inner, audit) =>
          cancelRefund(inner, audit, new InterMockAdapter({ webhookSecret: "", store }), p.ownerId, {
            refundId: twenty,
            reason: "Digitado por engano",
            expectedAmountCents: 2_000,
          }),
        );
        expect((await clashesOf(tx, p.paymentId))[0]).toMatchObject({
          resolved_at: null,
          resolved_refund_id: null,
        });
        expect((await matchesOf(tx, clash!.id)).every((m) => m.released_at !== null)).toBe(true);
        expect(await liveOf(tx, p.paymentId)).toEqual([
          { source: "owner", amount_cents: "3000", bank_refund_id: null },
        ]);
        // The owner says the R$ 30,00 is in it and the rest is other money: R$ 20,00 booked as the bank's.
        const again = await matchIt(tx, p.ownerId, {
          clashId: clash!.id,
          refundId: thirty,
          expectedAmountCents: 5_000,
          restIsOther: true,
        });
        expect(again).toMatchObject({
          parts: [{ refundId: thirty, amountCents: 3_000 }],
          rest: { amountCents: 2_000 },
        });
        await readAgain(tx, record, p.paymentId);
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("one typed refund that the bank returns as two: both wait and are matched to it in parts, never more than it", async () => {
      await inWorld(async (tx, w) => {
        const p = await paidByPix(tx, w);
        const typed = await p.typeBack(30_000, 45_000);
        const record = p.bankSays([devolvido("T1", 10_000), devolvido("T2", 20_000)]);
        expect(await bookPix(tx, ctx, record, webhook)).toMatchObject({
          refundsBooked: { count: 0, clashes: 2 },
        });
        const [t1, t2] = await clashesOf(tx, p.paymentId);
        await matchIt(tx, p.ownerId, { clashId: t1!.id, refundId: typed, expectedAmountCents: 10_000 });
        await matchIt(tx, p.ownerId, { clashId: t2!.id, refundId: typed, expectedAmountCents: 20_000 });
        await readAgain(tx, record, p.paymentId);
        // A third devolução finds nothing typed left: it is other money and is booked.
        const more = p.bankSays([...record.refunds, devolvido("T3", 5_000)]);
        expect(await bookPix(tx, ctx, more, webhook)).toMatchObject({
          refundsBooked: { count: 1, clashes: 0 },
        });
        // The database never lets one typed refund stand for more than it.
        const [t3] = await rows<{ id: string }>(
          tx,
          sql`insert into payment_refund_clashes (payment_id, e2e_id, bank_refund_id, amount_cents, live_refunds_cents, detected_at)
              select payment_id, e2e_id, 'T9', 1000, 0, now() from payment_refund_clashes where id = ${t1!.id} returning id`,
        );
        await asOwner(tx, async () => {
          await tx.execute(sql`savepoint s`);
          await tx.execute(
            sql`insert into payment_refund_clash_matches (clash_id, refund_id, amount_cents, matched_by)
                values (${t3!.id}, ${typed}, 1000, ${p.ownerId})`,
          );
          const refused = await tx
            .execute(sql`set constraints payment_refund_clash_matches_check immediate`)
            .then(
              () => "ok",
              (error: { cause?: { code?: string } }) => error.cause?.code ?? "error",
            );
          await tx.execute(sql`rollback to savepoint s`);
          expect(refused).toBe("23514");
        });
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    /** A Pix on no order paid `daysAgo` days ago, with the owner's typed refund of `typedCents`. */
    async function strayWithTyped(tx: DbExecutor, typedCents: number, daysAgo = 0) {
      const ownerId = await ownerOf(tx);
      const pixRecord = strayPix({
        amountCents: 12_000,
        paidAt: new Date(Date.now() - daysAgo * 86_400_000),
      });
      const first = await bookPix(tx, ctx, pixRecord, webhook);
      const provider = new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
      const typed = await withAudit(tx, ownerCtx(ownerId), (inner, audit) =>
        recordRefund(inner, audit, provider, ownerId, {
          paymentId: first.paymentId,
          amountCents: typedCents,
          expectedRefundableCents: 12_000,
          method: "pix",
          refundedOn: localDate(new Date()),
          reason: "Cliente pediu de volta",
          orderAction: "none",
        }),
      );
      return { ownerId, pixRecord, paymentId: first.paymentId, typedId: typed.refundId };
    }

    it("books the rest on the bank's own day, not the day the panel saw the devolução (review V1)", async () => {
      await inWorld(async (tx) => {
        const p = await strayWithTyped(tx, 2_000, 40);
        // The bank gave R$ 50,00 back 35 days ago; the panel reads it only now.
        const bankDay = new Date(Date.now() - 35 * 86_400_000);
        const record = { ...p.pixRecord, refunds: [devolvido("V1", 5_000, bankDay)] };
        expect(await bookPix(tx, ctx, record, reconcile)).toMatchObject({
          refundsBooked: { count: 0, clashes: 1 },
        });
        const [clash] = await clashesOf(tx, p.paymentId);
        const done = await matchIt(tx, p.ownerId, {
          clashId: clash!.id,
          refundId: p.typedId,
          expectedAmountCents: 5_000,
          restIsOther: true,
        });
        expect(done.rest).toMatchObject({ amountCents: 3_000, orderStatus: null });
        const [row] = await rows<{ refunded_at: Date; date: string }>(
          tx,
          sql`select r.refunded_at, l.date::text as date from payment_refunds r
              join ledger_entries l on l.refund_id = r.id and l.deleted_at is null where r.id = ${done.rest!.refundId}`,
        );
        expect(new Date(row!.refunded_at).toISOString()).toBe(bankDay.toISOString());
        expect(row!.date).toBe(localDate(bankDay));
        const [journal] = await rows<{ bank_time: string }>(
          tx,
          sql`select diff->'after'->>'bankTime' as bank_time from audit_events
              where entity_type = 'payment_refund' and entity_id = ${done.rest!.refundId}`,
        );
        expect(journal!.bank_time).toBe("true");
        await readAgain(tx, record, p.paymentId);
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("a Pix on no order: typed money and the rest booked as the bank's (review O2)", async () => {
      await inWorld(async (tx) => {
        const p = await strayWithTyped(tx, 2_000);
        const record = { ...p.pixRecord, refunds: [devolvido("N1", 12_000)] };
        expect(await bookPix(tx, ctx, record, webhook)).toMatchObject({
          refundsBooked: { count: 0, clashes: 1 },
        });
        const [clash] = await clashesOf(tx, p.paymentId);
        const done = await matchIt(tx, p.ownerId, {
          clashId: clash!.id,
          refundId: p.typedId,
          expectedAmountCents: 12_000,
          restIsOther: true,
        });
        expect(done).toMatchObject({ orderNumber: null, rest: { amountCents: 10_000, orderStatus: null } });
        expect(await liveOf(tx, p.paymentId)).toEqual([
          { source: "bank", amount_cents: "10000", bank_refund_id: "N1" },
          { source: "owner", amount_cents: "2000", bank_refund_id: null },
        ]);
        await readAgain(tx, record, p.paymentId);
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("refuses a rest that does not fit beside the payment's refunds, and writes nothing (review O2)", async () => {
      await inWorld(async (tx, w) => {
        const p = await paidByPix(tx, w);
        // The bank already gave R$ 300,00 back; the owner then typed R$ 100,00.
        expect(await bookPix(tx, ctx, p.bankSays([devolvido("R0", 30_000)]), webhook)).toMatchObject({
          refundsBooked: { count: 1 },
        });
        const typed = await p.typeBack(10_000, 15_000);
        // Then R$ 200,00 more: it does not fit (R$ 400,00 live of R$ 450,00).
        const record = p.bankSays([devolvido("R0", 30_000), devolvido("R1", 20_000)]);
        expect(await bookPix(tx, ctx, record, webhook)).toMatchObject({
          refundsBooked: { count: 0, clashes: 1 },
        });
        const [clash] = await clashesOf(tx, p.paymentId);
        const live = await liveOf(tx, p.paymentId);
        // The typed R$ 100,00 inside it leaves R$ 100,00 as the bank's, still R$ 50,00 too many.
        expect(
          await codeOf(
            matchIt(tx, p.ownerId, {
              clashId: clash!.id,
              refundId: typed,
              expectedAmountCents: 20_000,
              restIsOther: true,
            }),
          ),
        ).toBe("NOT_MATCHABLE");
        expect(await liveOf(tx, p.paymentId)).toEqual(live);
        expect(await matchesOf(tx, clash!.id)).toEqual([]);
        expect((await clashesOf(tx, p.paymentId))[0]).toMatchObject({ resolved_at: null });
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("words the count of typed refunds in Russian", () => {
      expect([1, 2, 5, 11, 21, 22, 25].map(refundsRu)).toEqual([
        "1 возврат",
        "2 возврата",
        "5 возвратов",
        "11 возвратов",
        "21 возврат",
        "22 возврата",
        "25 возвратов",
      ]);
    });

    it("equal sums on two orders: each payment's devolução waits only for its own typed refund", async () => {
      await inWorld(async (tx, w) => {
        const a = await paidByPix(tx, w, "A");
        const b = await paidByPix(tx, w, "B");
        const typedA = await a.typeBack(5_000, 45_000);
        // B's R$ 50,00 has nothing typed on B: booked at once, whatever was typed on A.
        const recordB = b.bankSays([devolvido("E1", 5_000)]);
        expect(await bookPix(tx, ctx, recordB, webhook)).toMatchObject({
          refundsBooked: { count: 1, clashes: 0 },
        });
        const recordA = a.bankSays([devolvido("E1", 5_000)]);
        expect(await bookPix(tx, ctx, recordA, webhook)).toMatchObject({
          refundsBooked: { count: 0, clashes: 1 },
        });
        const typedB = await b.typeBack(5_000, 40_000);
        const [clashA] = await clashesOf(tx, a.paymentId);
        // B's typed refund cannot stand for A's devolução.
        expect(
          await codeOf(
            matchIt(tx, a.ownerId, { clashId: clashA!.id, refundId: typedB, expectedAmountCents: 5_000 }),
          ),
        ).toBe("NOT_FOUND");
        await matchIt(tx, a.ownerId, { clashId: clashA!.id, refundId: typedA, expectedAmountCents: 5_000 });
        await readAgain(tx, recordA, a.paymentId);
        await readAgain(tx, recordB, b.paymentId);
        expect(await liveOf(tx, a.paymentId)).toEqual([
          { source: "owner", amount_cents: "5000", bank_refund_id: null },
        ]);
        expect((await liveOf(tx, b.paymentId)).map((r) => r.source)).toEqual(["bank", "owner"]);
        await tx.execute(sql`set constraints all immediate`);
      });
    });
  });
});
