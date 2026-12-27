import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/server/audit";
import { systemContext, withAudit } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { bookPix } from "@/server/payments/booking";
import { cancelRefund, recordRefund } from "@/server/payments/refunds";
import { recordManualPayment } from "@/server/payments/manual";
import { payInstallerPayout } from "@/server/payouts/payouts";
import { reconcileReceivedPix, reconcileWindow } from "@/server/payments/reconcile";
import type { PixProvider } from "@/server/payments/types";
import { parseReceivedPix } from "@/server/payments/webhook";
import type { PixRefund, ReceivedPix } from "@/server/payments/types";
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

  it("keeps a bank refund that the owner's typed refunds leave no room for as a clash, tells the owner once and books the rest", async () => {
    await inWorld(async (tx, w) => {
      const owner = (
        await rows<{ id: string }>(tx, sql`select id from users where role = 'owner' limit 1`)
      )[0]!.id;
      const { pix, txid } = await finishB(tx, w);
      const { pix: paid } = pix.simulatePayment({ txid, payerName: "Joana Silva" });
      const first = await bookPix(tx, ctx, paid, webhook);
      // The owner types the bank's refund by hand first (rule 2), as R$ 300,00 by Pix.
      await withAudit(
        tx,
        { actorType: "user", actorId: owner, actorRole: "owner", channel: "web" },
        (inner, audit) =>
          recordRefund(inner, audit, pix, owner, {
            paymentId: first.paymentId,
            amountCents: 30_000,
            expectedRefundableCents: 45_000,
            method: "pix",
            refundedOn: localDate(new Date()),
            reason: "Cliente pediu de volta",
            orderAction: "await_payment",
          }),
      );
      // The bank then reports it (R$ 300,00, no room left) and another of R$ 100,00 (room left).
      const both = { ...paid, refunds: [devolvido("D8", 30_000), devolvido("D9", 10_000)] };
      expect(await bookPix(tx, ctx, both, webhook)).toMatchObject({
        refundsBooked: { count: 1, cents: 10_000, clashes: 1 },
      });
      expect(await bookPix(tx, ctx, both, webhook)).toEqual({
        kind: "duplicate",
        paymentId: first.paymentId,
        refundsReported: 0,
        refundCentsReported: 0,
      });
      expect((await refundsOf(tx, first.paymentId)).map((r) => [r.source, r.bank_refund_id])).toEqual([
        ["owner", null],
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
        { bank_refund_id: "D8", amount_cents: "30000", live_refunds_cents: "30000", resolved_at: null },
      ]);
      const journal = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events
            where action = 'refund_reported' and entity_id = ${first.paymentId} and diff->'after'->>'clash' = 'true'`,
      );
      expect(journal).toHaveLength(1);
      expect(journal[0]!.summary_ru).toContain("возвраты по этому платежу уже R$ 300,00");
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
          text: `Casa Prumo: банк вернул R$ 300,00 по Pix на R$ 450,00, заказ ${label}, а возвраты по этому платежу уже R$ 300,00: проверьте. Если вы записали этот возврат вручную, отмените свою запись: панель сразу запишет возврат банка.`,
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

  describe("an inbox Pix the bank gave back in full (S1d-4)", () => {
    const inboxOf = (tx: DbExecutor, paymentId: string) =>
      rows<{
        id: string;
        resolved_at: Date | null;
        resolved_by: string | null;
        resolved_refund_id: string | null;
        resolution_note: string | null;
      }>(
        tx,
        sql`select id, resolved_at, resolved_by, resolved_refund_id, resolution_note from unmatched_payments
            where payment_id = ${paymentId}`,
      ).then((r) => r[0]!);

    it("is closed by the system with the bank's refund named, and a partly refunded one stays open", async () => {
      await inWorld(async (tx) => {
        const pix = strayPix();
        const first = await bookPix(tx, ctx, pix, webhook);
        await bookPix(tx, ctx, { ...pix, refunds: [devolvido("DI1", 2_345)] }, webhook);
        expect(await inboxOf(tx, first.paymentId)).toMatchObject({
          resolved_at: null,
          resolved_refund_id: null,
        });
        await bookPix(
          tx,
          ctx,
          { ...pix, refunds: [devolvido("DI1", 2_345), devolvido("DI2", 10_000)] },
          webhook,
        );
        const inbox = await inboxOf(tx, first.paymentId);
        const last = (await refundsOf(tx, first.paymentId)).find((r) => r.bank_refund_id === "DI2")!;
        expect(inbox).toMatchObject({ resolved_by: null, resolved_refund_id: last.id });
        expect(inbox.resolved_at).not.toBeNull();
        expect(inbox.resolution_note).toContain("банк вернул клиенту целиком");
        const journal = await rows<{ actor_type: string; actor_id: string | null; summary_ru: string }>(
          tx,
          sql`select actor_type, actor_id, summary_ru from audit_events
              where entity_type = 'unmatched_payment' and entity_id = ${inbox.id}`,
        );
        expect(journal).toEqual([
          { actor_type: "webhook", actor_id: null, summary_ru: expect.stringContaining("закрыт системой") },
        ]);
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    const ownerIdOf = async (tx: DbExecutor) =>
      (await rows<{ id: string }>(tx, sql`select id from users where role = 'owner' limit 1`))[0]!.id;
    const asOwnerCtx = (id: string) =>
      ({ actorType: "user", actorId: id, actorRole: "owner", channel: "web" }) as const;
    const typeRefund = (
      tx: DbExecutor,
      ownerId: string,
      paymentId: string,
      cents: number,
      refundable: number,
    ) =>
      withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
        recordRefund(
          inner,
          audit,
          new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() }),
          ownerId,
          {
            paymentId,
            amountCents: cents,
            expectedRefundableCents: refundable,
            method: "pix",
            refundedOn: localDate(new Date()),
            reason: "Cliente pediu de volta",
            orderAction: "none",
          },
        ),
      );
    const cancelTyped = (
      tx: DbExecutor,
      ownerId: string,
      refundId: string,
      cents: number,
      provider: PixProvider,
    ) =>
      withAudit(tx, asOwnerCtx(ownerId), (inner, audit) =>
        cancelRefund(inner, audit, provider, ownerId, {
          refundId,
          reason: "Digitado por engano",
          expectedAmountCents: cents,
        }),
      );

    it("opens again, with no refund named, when the owner's part of a mixed full refund is cancelled (review F1)", async () => {
      await inWorld(async (tx) => {
        const ownerId = await ownerIdOf(tx);
        const pix = strayPix({ amountCents: 15_000 });
        const first = await bookPix(tx, ctx, pix, webhook);
        const typed = await typeRefund(tx, ownerId, first.paymentId, 5_000, 15_000);
        await bookPix(tx, ctx, { ...pix, refunds: [devolvido("DM1", 10_000)] }, webhook);
        const bank = (await refundsOf(tx, first.paymentId)).find((r) => r.source === "bank")!;
        expect(await inboxOf(tx, first.paymentId)).toMatchObject({
          resolved_by: null,
          resolved_refund_id: bank.id,
        });
        const store = createMemoryPixStore();
        store.putPix({ ...pix, refunds: [devolvido("DM1", 10_000)] });
        await cancelTyped(
          tx,
          ownerId,
          typed.refundId,
          5_000,
          new InterMockAdapter({ webhookSecret: "", store }),
        );
        expect(await inboxOf(tx, first.paymentId)).toMatchObject({
          resolved_at: null,
          resolved_by: null,
          resolved_refund_id: null,
          resolution_note: null,
        });
        const live = await rows<{ source: string; amount_cents: string }>(
          tx,
          sql`select source, amount_cents from payment_refunds
              where payment_id = ${first.paymentId} and reversed_at is null`,
        );
        expect(live).toEqual([{ source: "bank", amount_cents: "10000" }]);
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("is closed naming the bank's refund when the owner's full refund is cancelled and the bank's waited as a clash (review F2)", async () => {
      await inWorld(async (tx) => {
        const ownerId = await ownerIdOf(tx);
        const pix = strayPix({ amountCents: 15_000 });
        const first = await bookPix(tx, ctx, pix, webhook);
        const typed = await typeRefund(tx, ownerId, first.paymentId, 15_000, 15_000);
        expect(await inboxOf(tx, first.paymentId)).toMatchObject({ resolved_by: ownerId });
        const refunded = { ...pix, refunds: [devolvido("DM2", 15_000)] };
        expect(await bookPix(tx, ctx, refunded, webhook)).toMatchObject({ refundsBooked: { clashes: 1 } });
        const store = createMemoryPixStore();
        store.putPix(refunded);
        const cancelled = await cancelTyped(
          tx,
          ownerId,
          typed.refundId,
          15_000,
          new InterMockAdapter({ webhookSecret: "", store }),
        );
        expect(cancelled.clash).toMatchObject({ booked: 1, stillWaiting: 0 });
        const bank = (await refundsOf(tx, first.paymentId)).find((r) => r.source === "bank")!;
        const inbox = await inboxOf(tx, first.paymentId);
        expect(inbox).toMatchObject({ resolved_by: null, resolved_refund_id: bank.id });
        expect(inbox.resolved_at).not.toBeNull();
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("is closed when the first record of the Pix already carries the whole refund", async () => {
      await inWorld(async (tx) => {
        const pix = strayPix({ refunds: [devolvido("DI3", 12_345)] });
        const first = await bookPix(tx, ctx, pix, reconcile);
        expect(first).toMatchObject({ kind: "unmatched", refundsBooked: { count: 1 } });
        expect((await inboxOf(tx, first.paymentId)).resolved_refund_id).not.toBeNull();
        await tx.execute(sql`set constraints all immediate`);
      });
    });

    it("the database lets a row close without a person only for a live bank refund of its own Pix", async () => {
      await inWorld(async (tx) => {
        const one = await bookPix(tx, ctx, strayPix(), webhook);
        const two = await bookPix(tx, ctx, strayPix({ refunds: [devolvido("DI4", 1_000)] }), webhook);
        const [otherRefund] = await refundsOf(tx, two.paymentId);
        const owner = (
          await rows<{ id: string }>(tx, sql`select id from users where role = 'owner' limit 1`)
        )[0]!.id;
        const attempt = (set: ReturnType<typeof sql>) =>
          asOwner(tx, async () => {
            await tx.execute(sql`savepoint s`);
            try {
              await tx.execute(sql`update unmatched_payments set ${set} where payment_id = ${one.paymentId}`);
              await tx.execute(sql`set constraints unmatched_payments_refund immediate`);
              await tx.execute(sql`release savepoint s`);
              return "ok";
            } catch (error) {
              await tx.execute(sql`rollback to savepoint s`);
              return (error as { cause?: { code?: string }; code?: string }).cause?.code ?? "error";
            } finally {
              await tx.execute(sql`set constraints unmatched_payments_refund deferred`);
            }
          });
        // Neither a person nor a refund, or both: refused by the check.
        expect(await attempt(sql`resolved_at = now()`)).toBe("23514");
        expect(
          await attempt(
            sql`resolved_at = now(), resolved_by = ${owner}, resolved_refund_id = ${otherRefund!.id}`,
          ),
        ).toBe("23514");
        // The bank refund of another Pix: refused by the trigger.
        expect(await attempt(sql`resolved_at = now(), resolved_refund_id = ${otherRefund!.id}`)).toBe(
          "23514",
        );
        // A person still closes it as before.
        expect(await attempt(sql`resolved_at = now(), resolved_by = ${owner}, resolution_note = 'ok'`)).toBe(
          "ok",
        );
      });
    });
  });

  describe("a clash read again (S1d-2)", () => {
    const owner = async (tx: DbExecutor) =>
      (await rows<{ id: string }>(tx, sql`select id from users where role = 'owner' limit 1`))[0]!.id;
    const asOwnerCtx = (id: string) =>
      ({ actorType: "user", actorId: id, actorRole: "owner", channel: "web" }) as const;

    /** B's order paid by Pix, the owner's typed refund of R$ 300,00, then the bank's own devolução of it. */
    async function clashed(tx: DbExecutor, w: World) {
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
          method: "pix",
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
      return { pix, paymentId: first.paymentId, cancel };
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
});
