import { eq, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { previewRefund } from "@/server/payments/refund-preview";
import { ensureOrderCharge } from "@/server/payments/charges";
import { describe, expect, it } from "vitest";
import type { ManualPaymentDraft } from "@/features/finance/manual-payment";
import { systemContext, withAudit, type DbExecutor } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { bookPix } from "@/server/payments/booking";
import { recordManualPayment } from "@/server/payments/manual";
import { matchUnmatchedPix, PixMatchError } from "@/server/payments/match";
import { reversePayment, ReversalError } from "@/server/payments/reverse";
import {
  cancelRefund,
  decideRefund,
  recordRefund,
  RefundError,
  type DecideRefundRequest,
  type RefundRequest,
} from "@/server/payments/refunds";
import { runSqlReadonly } from "@/server/reporting/run-sql";
import { checkBooks } from "@/server/finance/books-check";
import { loadFinanceData } from "@/server/repositories/db/finance";
import { deleteLedgerEntry, LedgerError, updateLedgerEntry } from "@/server/finance/ledger";
import { correctPartnerCommission } from "@/server/partners/commissions";
import { receivedOf } from "@/server/payments/received";
import type { ReceivedPix } from "@/server/payments/types";
import { moveOrder, MoveError } from "@/server/orders/moves";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run, type World } from "../installer/world";

// S1b-2 on a real PostgreSQL, as the app role with row-level security: the owner
// records money given back to a client (rule 2: the order waits for it again, or
// needs no decision) and cancels a refund typed by mistake (rule 4). The books get
// a minus line; a paid order that waits again loses its unpaid shares and comes
// back paid, once, when the money is in; a Pix on no order is sent back with no
// order. Refused: more than the payment holds, a stale figure, the actions that
// come with S1b-2b, someone other than the owner. A partly refunded inbox Pix is
// not matched, closing an order as lost closes its waiting refunds, and the
// agents' payment view shows the refunded part.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const ownerOf = async (tx: DbExecutor) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = 'owner' and status = 'active' order by email limit 1`,
    )
  )[0]!.id;

const bank = () => new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
const ctxOf = (actorId: string) =>
  ({ actorType: "user", actorId, actorRole: "owner", channel: "web" }) as const;

const pay = (
  tx: DbExecutor,
  owner: string,
  orderId: string,
  amount: string,
  expectedDueCents: number,
  provider = bank(),
  method: ManualPaymentDraft["method"] = "cash",
) =>
  withAudit(tx, ctxOf(owner), (inner, audit) =>
    recordManualPayment(inner, audit, provider, owner, {
      orderId,
      draft: { method, amount, date: localDate(new Date()), note: "" },
      expectedDueCents,
    }),
  );

const reverse = (
  tx: DbExecutor,
  actor: string,
  paymentId: string,
  expectedAmountCents: number,
  reason = "Valor digitado errado",
  provider = bank(),
) =>
  withAudit(tx, ctxOf(actor), (inner, audit) =>
    reversePayment(inner, audit, provider, actor, { paymentId, reason, expectedAmountCents }),
  );

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof ReversalError) return error.code;
    throw error;
  }
};

const payModel = (tx: DbExecutor, userId: string) =>
  asOwner(tx, () =>
    tx.execute(
      sql`insert into pay_models (user_id, type, params, effective_from)
          values (${userId}, 'pct_of_job'::pay_model_type, ${JSON.stringify({ share_bp: 4000 })}::jsonb, ${localDate(new Date())})`,
    ),
  );

/** A partner at 10 % who brought the client of `orderId`. */
async function partnerOf(tx: DbExecutor, orderId: string) {
  const [partner] = await rows<{ id: string }>(
    tx,
    sql`insert into partners (name, type, status, commission_bp, b2b_prices, contract_since)
        values ('Estúdio Teste', 'designer', 'active', 1000, true, '2026-01-01') returning id`,
  );
  await rows(
    tx,
    sql`update clients set partner_id = ${partner!.id} where id = (select client_id from orders where id = ${orderId})`,
  );
  return partner!.id;
}

/** Finishes A's job: the order then waits for its money with an active Pix QR. */
async function finishA(tx: DbExecutor, w: World, pix: InterMockAdapter) {
  await readyToFinish(tx, w.installerA, w.jobA);
  return run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
}

const orderOf = (tx: DbExecutor, orderId: string) =>
  rows<{ status: string; paid_at: Date | null }>(
    tx,
    sql`select status, paid_at from orders where id = ${orderId}`,
  ).then((r) => r[0]!);

const moneyOf = (tx: DbExecutor, orderId: string) =>
  rows<{ accruals: string; live_commissions: string; margins: string }>(
    tx,
    sql`select (select count(*) from payout_accruals where order_id = ${orderId}) as accruals,
               (select count(*) from partner_commissions where order_id = ${orderId} and status <> 'cancelled') as live_commissions,
               (select count(*) from order_margins where order_id = ${orderId}) as margins`,
  ).then((r) => r[0]!);

let seq = 0;
/** A Pix to the key, booked as the webhook would: it lands in the inbox. */
async function strayPix(tx: DbExecutor, amountCents: number) {
  seq += 1;
  const pix: ReceivedPix = {
    e2eId: `E00000000202612230100RFND${String(seq).padStart(7, "0")}`,
    txid: null,
    amountCents,
    paidAt: new Date(),
    pixKey: "mock-pix-key@casaprumo.invalid",
    payerInfo: null,
    payerNameMasked: "Joana S.",
    refunds: [],
  };
  const outcome = await bookPix(tx, systemContext("webhook"), pix, { provider: "mock", source: "webhook" });
  if (outcome.kind !== "unmatched") throw new Error("expected an unmatched Pix");
  const [inbox] = await rows<{ id: string }>(
    tx,
    sql`select id from unmatched_payments where payment_id = ${outcome.paymentId}`,
  );
  return { paymentId: outcome.paymentId, unmatchedId: inbox!.id };
}

/** One column of an agents' view, read as the agents read it (owner's scope, read-only). */
const viewValue = async (tx: DbExecutor, owner: string, query: string) => {
  const out = await runSqlReadonly(
    {
      transaction: async (fn) => {
        let r: Awaited<ReturnType<typeof fn>> | undefined;
        try {
          await tx.transaction(async (sp) => {
            r = await fn(sp);
            throw new Error("rollback");
          });
        } catch (error) {
          if ((error as Error).message !== "rollback") throw error;
        }
        return r!;
      },
    },
    owner,
    query,
  );
  return out.rows;
};

const refund = (
  tx: DbExecutor,
  actor: string,
  request: Partial<RefundRequest> & {
    paymentId: string;
    amountCents: number;
    expectedRefundableCents: number;
  },
  provider = bank(),
) =>
  withAudit(tx, ctxOf(actor), (inner, audit) =>
    recordRefund(inner, audit, provider, actor, {
      method: "cash",
      refundedOn: localDate(new Date()),
      reason: "Cliente pediu de volta",
      orderAction: "await_payment",
      ...request,
    }),
  );

const unrefund = (
  tx: DbExecutor,
  actor: string,
  refundId: string,
  expectedAmountCents: number,
  provider = bank(),
) =>
  withAudit(tx, ctxOf(actor), (inner, audit) =>
    cancelRefund(inner, audit, provider, actor, {
      refundId,
      reason: "Devolução digitada por engano",
      expectedAmountCents,
    }),
  );

const refundCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (
      error instanceof RefundError ||
      error instanceof PixMatchError ||
      error instanceof MoveError ||
      error instanceof LedgerError
    )
      return error.code;
    throw error;
  }
};

const minusLines = (tx: DbExecutor, refundId: string) =>
  rows<{ amount_cents: string; type: string; date: string; deleted: boolean; order_id: string | null }>(
    tx,
    sql`select amount_cents, type, date::text as date, deleted_at is not null as deleted, order_id
          from ledger_entries where refund_id = ${refundId}`,
  );

/**
 * The nightly books check's count of differences by kind (S1f). The demo's invented books
 * do not agree, so a test compares the count before and after: a refund adds no difference.
 */
const booksDiff = async (tx: DbExecutor) => (await checkBooks(tx)).byKind;

describe("money given back to a client (S1b-2)", () => {
  it("part of an advance goes back: the order stays scheduled and owes it again; the books get a minus line", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const adv = await pay(tx, owner, w.orderB, "100,00", 45_000);
      const books = await booksDiff(tx);
      const result = await refund(tx, owner, {
        paymentId: adv.paymentId,
        amountCents: 3_000,
        expectedRefundableCents: 10_000,
      });
      expect(result).toMatchObject({
        orderStatus: "job_scheduled",
        receivedCents: 7_000,
        dueCents: 38_000,
        unpaid: null,
      });
      expect(await minusLines(tx, result.refundId)).toEqual([
        {
          amount_cents: "-3000",
          type: "income",
          date: localDate(new Date()),
          deleted: false,
          order_id: w.orderB,
        },
      ]);
      expect(await booksDiff(tx)).toEqual(books);
      // The screen's figure moved: the next refund must name what the payment holds now.
      expect(
        await refundCode(
          refund(tx, owner, {
            paymentId: adv.paymentId,
            amountCents: 1_000,
            expectedRefundableCents: 10_000,
          }),
        ),
      ).toBe("STALE");
      expect(
        await refundCode(
          refund(tx, owner, { paymentId: adv.paymentId, amountCents: 7_001, expectedRefundableCents: 7_000 }),
        ),
      ).toBe("TOO_MUCH");
    });
  });

  it("a paid order that waits for refunded money loses its unpaid shares; cancelling the refund pays it again once", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      await payModel(tx, w.installerA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      expect(await moneyOf(tx, w.orderA)).toEqual({ accruals: "1", live_commissions: "1", margins: "1" });
      const books = await booksDiff(tx);

      const back = await refund(
        tx,
        owner,
        { paymentId: paid.paymentId, amountCents: 5_000, expectedRefundableCents: 45_000 },
        pix,
      );
      expect(back).toMatchObject({ orderStatus: "partially_paid", receivedCents: 40_000, dueCents: 5_000 });
      expect(await orderOf(tx, w.orderA)).toMatchObject({ status: "partially_paid", paid_at: null });
      expect(await moneyOf(tx, w.orderA)).toEqual({ accruals: "0", live_commissions: "0", margins: "0" });
      const [cancelled] = await rows<{ cancelled_by_payment_id: string }>(
        tx,
        sql`select cancelled_by_payment_id from partner_commissions where order_id = ${w.orderA} and kind = 'accrual'`,
      );
      expect(cancelled!.cancelled_by_payment_id).toBe(paid.paymentId);
      expect(await booksDiff(tx)).toEqual(books);

      const undone = await unrefund(tx, owner, back.refundId, 5_000, pix);
      expect(undone).toMatchObject({ orderStatus: "paid", receivedCents: 45_000, dueCents: 0 });
      expect((await minusLines(tx, back.refundId))[0]).toMatchObject({ deleted: true });
      expect(await moneyOf(tx, w.orderA)).toEqual({ accruals: "1", live_commissions: "1", margins: "1" });
      expect(await booksDiff(tx)).toEqual(books);
      // The cancel is final for that refund; the payment holds its full amount again.
      expect(await refundCode(unrefund(tx, owner, back.refundId, 5_000, pix))).toBe("STALE");
      expect(
        await viewValue(
          tx,
          owner,
          `select refunded_cents from reporting.v_payments where payment_id = '${paid.paymentId}'`,
        ),
      ).toEqual([{ refunded_cents: "0" }]);
    });
  });

  it("a stray Pix is sent back with no order; partly refunded, it cannot be matched yet", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const stray = await strayPix(tx, 20_000);
      expect(
        await refundCode(
          refund(tx, owner, {
            paymentId: stray.paymentId,
            amountCents: 5_000,
            expectedRefundableCents: 20_000,
            method: "pix",
          }),
        ),
      ).toBe("ACTION");
      const back = await refund(tx, owner, {
        paymentId: stray.paymentId,
        amountCents: 5_000,
        expectedRefundableCents: 20_000,
        method: "pix",
        orderAction: "none",
      });
      expect(back.orderNumber).toBeNull();
      expect(await minusLines(tx, back.refundId)).toEqual([
        {
          amount_cents: "-5000",
          type: "income",
          date: localDate(new Date()),
          deleted: false,
          order_id: null,
        },
      ]);
      expect(
        await viewValue(
          tx,
          owner,
          `select refunded_cents from reporting.v_unmatched_payments where unmatched_id = '${stray.unmatchedId}'`,
        ),
      ).toEqual([{ refunded_cents: "5000" }]);
      expect(
        await refundCode(
          withAudit(tx, ctxOf(owner), (inner, audit) =>
            matchUnmatchedPix(inner, audit, bank(), owner, {
              unmatchedId: stray.unmatchedId,
              orderId: w.orderB,
              expectedDueCents: 45_000,
            }),
          ),
        ),
      ).toBe("REFUNDED");
    });
  });

  it("the order's paid day comes from money the client kept, not from a payment given back in full", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const day = (back: number) => localDate(new Date(Date.now() - back * 86_400_000));
      const older = await withAudit(tx, ctxOf(owner), (inner, audit) =>
        recordManualPayment(inner, audit, bank(), owner, {
          orderId: w.orderB,
          draft: { method: "cash", amount: "100,00", date: day(2), note: "" },
          expectedDueCents: 45_000,
        }),
      );
      const newer = await withAudit(tx, ctxOf(owner), (inner, audit) =>
        recordManualPayment(inner, audit, bank(), owner, {
          orderId: w.orderB,
          draft: { method: "cash", amount: "50,00", date: day(1), note: "" },
          expectedDueCents: 35_000,
        }),
      );
      await refund(tx, owner, {
        paymentId: newer.paymentId,
        amountCents: 5_000,
        expectedRefundableCents: 5_000,
      });
      const [paidAt] = await rows<{ paid_at: Date }>(
        tx,
        sql`select paid_at from payments where id = ${older.paymentId}`,
      );
      const money = await asOwner(tx, () => receivedOf(tx, w.orderB));
      expect(money).toMatchObject({ receivedCents: 10_000 });
      expect(money.lastPaidAt?.toISOString()).toBe(new Date(paidAt!.paid_at).toISOString());
    });
  });

  it("closing an order as lost closes its waiting refunds; a manager cannot", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const adv = await pay(tx, owner, w.orderB, "100,00", 45_000);
      const back = await refund(tx, owner, {
        paymentId: adv.paymentId,
        amountCents: 10_000,
        expectedRefundableCents: 10_000,
      });
      const label = (
        await rows<{ n: number }>(tx, sql`select number as n from orders where id = ${w.orderB}`)
      )[0]!.n;
      const lose = (actor: string) =>
        withAudit(tx, ctxOf(actor), (inner, audit) =>
          moveOrder(inner, audit, bank(), actor, {
            orderNumber: `#${String(label).padStart(4, "0")}`,
            draft: { from: "job_scheduled", to: "lost", refusalReason: "postponed" },
          }),
        );
      const [manager] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status) values ('Gerente', 'gerente.s1b@test.example', 'manager', 'active') returning id`,
      );
      expect(await refundCode(lose(manager!.id))).toBe("REFUND_DECISION");
      await lose(owner);
      expect(await orderStatusOf(tx, w.orderB)).toBe("lost");
      const [decided] = await rows<{ order_action: string; decided_by: string }>(
        tx,
        sql`select order_action, decided_by from payment_refunds where id = ${back.refundId}`,
      );
      expect(decided).toEqual({ order_action: "close_order", decided_by: owner });
      // A refund decided with the order's close is undone with S1b-2b.
      expect(await refundCode(unrefund(tx, owner, back.refundId, 10_000))).toBe("NOT_CANCELLABLE");
    });
  });

  it("refuses the actions of S1b-2b, a refund before its payment's day, a short reason and anyone but the owner", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const adv = await pay(tx, owner, w.orderB, "100,00", 45_000);
      const base = { paymentId: adv.paymentId, amountCents: 1_000, expectedRefundableCents: 10_000 };
      // «Закрыть заказ» needs the reason it is lost, and all of its money back.
      expect(await refundCode(refund(tx, owner, { ...base, orderAction: "close_order" }))).toBe("INVALID");
      expect(
        await refundCode(
          refund(tx, owner, { ...base, orderAction: "close_order", lostReason: "too_expensive" }),
        ),
      ).toBe("ACTION");
      expect(await refundCode(refund(tx, owner, { ...base, orderAction: "none" }))).toBe("ACTION");
      expect(await refundCode(refund(tx, owner, { ...base, refundedOn: "2020-01-01" }))).toBe("INVALID");
      // A day that does not exist is refused before the database sees it.
      expect(await refundCode(refund(tx, owner, { ...base, refundedOn: "2026-02-31" }))).toBe("INVALID");
      expect(await refundCode(refund(tx, owner, { ...base, reason: "erro" }))).toBe("INVALID");
      const [manager] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status) values ('Gerente', 'gerente.s1b2@test.example', 'manager', 'active') returning id`,
      );
      expect(await refundCode(refund(tx, manager!.id, base))).toBe("FORBIDDEN");
      // A payment with a live refund cannot be cancelled as a mistake.
      await refund(tx, owner, base);
      expect(await code(reverse(tx, owner, adv.paymentId, 10_000))).toBe("HAS_REFUNDS");
    });
  });

  it("a refund's minus line is never edited or deleted by hand, with or without an order", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const adv = await pay(tx, owner, w.orderB, "100,00", 45_000);
      const onOrder = await refund(tx, owner, {
        paymentId: adv.paymentId,
        amountCents: 2_000,
        expectedRefundableCents: 10_000,
      });
      const stray = await strayPix(tx, 20_000);
      const onNoOrder = await refund(tx, owner, {
        paymentId: stray.paymentId,
        amountCents: 20_000,
        expectedRefundableCents: 20_000,
        method: "pix",
        orderAction: "none",
      });
      for (const refundId of [onOrder.refundId, onNoOrder.refundId]) {
        const [line] = await rows<{ id: string; version: string }>(
          tx,
          sql`select id, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as version
                from ledger_entries where refund_id = ${refundId} and deleted_at is null`,
        );
        const today = localDate(new Date());
        expect(
          await refundCode(
            withAudit(tx, ctxOf(owner), (inner, audit) =>
              updateLedgerEntry(inner, audit, owner, {
                id: line!.id,
                version: line!.version,
                draft: {
                  type: "expense",
                  category: "consumables",
                  amount: "1,00",
                  date: today,
                  method: "pix",
                  orderNumber: "",
                  note: "Teste",
                },
                reason: "Teste de bloqueio",
              }),
            ),
          ),
        ).toBe("LOCKED");
        expect(
          await refundCode(
            withAudit(tx, ctxOf(owner), (inner, audit) =>
              deleteLedgerEntry(inner, audit, owner, {
                id: line!.id,
                version: line!.version,
                reason: "Teste de bloqueio",
              }),
            ),
          ),
        ).toBe("LOCKED");
        expect((await minusLines(tx, refundId))[0]).toMatchObject({ deleted: false });
        // The Finance screen shows it locked too.
        const shown = (await asOwner(tx, () => loadFinanceData(tx, new Date()))).ledger.find(
          (e) => e.id === line!.id,
        );
        expect(shown?.linked).toBe("payment");
      }
    });
  });

  it("money above an advance's amount goes back with no decision; the order stays scheduled", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      // The whole amount in advance, a refund typed by mistake, the client pays it again,
      // the refund is cancelled: the order now holds twice its amount.
      const first = await pay(tx, owner, w.orderB, "450,00", 45_000);
      const mistake = await refund(tx, owner, {
        paymentId: first.paymentId,
        amountCents: 45_000,
        expectedRefundableCents: 45_000,
      });
      expect(mistake).toMatchObject({ orderStatus: "job_scheduled", dueCents: 45_000 });
      const again = await pay(tx, owner, w.orderB, "450,00", 45_000);
      expect(await unrefund(tx, owner, mistake.refundId, 45_000)).toMatchObject({
        orderStatus: "job_scheduled",
        receivedCents: 90_000,
      });
      const extra = { paymentId: again.paymentId, amountCents: 45_000, expectedRefundableCents: 45_000 };
      // The order still holds its amount, so it waits for nothing.
      expect(await refundCode(refund(tx, owner, extra))).toBe("ACTION");
      expect(await refund(tx, owner, { ...extra, orderAction: "none" })).toMatchObject({
        orderStatus: "job_scheduled",
        receivedCents: 45_000,
        dueCents: 0,
      });
    });
  });

  it("a refunded paid order paid again by new money accrues once; the refund cancelled later gives the extra back with no decision", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      await payModel(tx, w.installerA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const books = await booksDiff(tx);
      const back = await refund(
        tx,
        owner,
        { paymentId: paid.paymentId, amountCents: 5_000, expectedRefundableCents: 45_000 },
        pix,
      );
      expect(back).toMatchObject({ orderStatus: "partially_paid", dueCents: 5_000 });

      // (a) The client pays the R$ 50 again: paid once more, one accrual, one commission.
      const rest = await pay(tx, owner, w.orderA, "50,00", 5_000, pix);
      expect(await orderOf(tx, w.orderA)).toMatchObject({ status: "paid" });
      expect(await moneyOf(tx, w.orderA)).toEqual({ accruals: "1", live_commissions: "1", margins: "1" });
      const [days] = await rows<{ order_paid: Date; rest_paid: Date }>(
        tx,
        sql`select o.paid_at as order_paid, p.paid_at as rest_paid
              from orders o, payments p where o.id = ${w.orderA} and p.id = ${rest.paymentId}`,
      );
      expect(new Date(days!.order_paid).toISOString()).toBe(new Date(days!.rest_paid).toISOString());
      expect(await booksDiff(tx)).toEqual(books);

      // (b) The first refund was typed by mistake: the order stays paid with R$ 50 above its amount,
      // nothing accrues twice, and the R$ 50 goes back with no decision.
      expect(await unrefund(tx, owner, back.refundId, 5_000, pix)).toMatchObject({
        orderStatus: "paid",
        receivedCents: 50_000,
      });
      expect(await moneyOf(tx, w.orderA)).toEqual({ accruals: "1", live_commissions: "1", margins: "1" });
      expect(
        await refund(
          tx,
          owner,
          {
            paymentId: rest.paymentId,
            amountCents: 5_000,
            expectedRefundableCents: 5_000,
            orderAction: "none",
          },
          pix,
        ),
      ).toMatchObject({ orderStatus: "paid", receivedCents: 45_000, unpaid: null });
      expect(await moneyOf(tx, w.orderA)).toEqual({ accruals: "1", live_commissions: "1", margins: "1" });
      expect(await booksDiff(tx)).toEqual(books);
    });
  });

  it("the preview of a discount on a partly paid order leaves its active QR alone, here and at the bank (S1e-2b)", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const advance = await pay(tx, owner, w.orderA, "300,00", 45_000, pix);
      await finishA(tx, w, pix);
      const [active] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      expect(active).toBeDefined();
      await previewRefund(tx, owner, {
        paymentId: advance.paymentId,
        amountCents: 10_000,
        method: "cash",
        refundedOn: localDate(new Date()),
        reason: "Prévia do desconto",
        orderAction: "reduce_amount",
        expectedRefundableCents: 30_000,
      });
      // The save would withdraw it; the preview withdrew nothing.
      const [still] = await rows<{ status: string }>(
        tx,
        sql`select status from pix_charges where txid = ${active!.txid}`,
      );
      expect(still!.status).toBe("active");
      expect((await pix.getCharge(active!.txid)).state).toBe("active");
      expect(
        (await rows<{ n: string }>(tx, sql`select count(*)::text as n from payment_refunds`))[0]!.n,
      ).toBe("0");
    });
  });

  it("a refund withdraws the order's active QR; a QR the client already paid stops it before anything is written", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const advance = await pay(tx, owner, w.orderA, "300,00", 45_000, pix);
      await finishA(tx, w, pix);
      const qr = async () =>
        (
          await rows<{ txid: string }>(
            tx,
            sql`select txid from pix_charges where order_id = ${w.orderA} and status = 'active'`,
          )
        )[0];
      const before = await qr();
      const back = await refund(
        tx,
        owner,
        { paymentId: advance.paymentId, amountCents: 10_000, expectedRefundableCents: 30_000 },
        pix,
      );
      expect(back).toMatchObject({
        orderStatus: "partially_paid",
        dueCents: 25_000,
        closedChargeTxid: before!.txid,
      });
      expect(await qr()).toBeUndefined();

      // The «new QR» button, and the client pays it before the next refund reaches the bank.
      await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      const fresh = await qr();
      pix.simulatePayment({ txid: fresh!.txid });
      const count = () =>
        rows<{ refunds: string; lines: string }>(
          tx,
          sql`select (select count(*) from payment_refunds) as refunds,
                     (select count(*) from ledger_entries where refund_id is not null) as lines`,
        ).then((r) => r[0]!);
      const counted = await count();
      expect(
        await refundCode(
          refund(
            tx,
            owner,
            { paymentId: advance.paymentId, amountCents: 1_000, expectedRefundableCents: 20_000 },
            pix,
          ),
        ),
      ).toBe("PIX_PAID");
      expect(await count()).toEqual(counted);
      expect(await qr()).toEqual(fresh);
    });
  });

  it("Finance → Операции names what the owner's money actions need on each row (S1e)", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const adv = await pay(tx, owner, w.orderB, "100,00", 45_000);
      const stray = await strayPix(tx, 20_000);
      const rowsOf = async () =>
        (await asOwner(tx, () => loadFinanceData(tx, new Date(), { payments: true }))).ledger;
      const incomeOf = (ledger: Awaited<ReturnType<typeof rowsOf>>, paymentId: string) =>
        ledger.find((e) => e.payment?.id === paymentId);
      let ledger = await rowsOf();
      expect(incomeOf(ledger, adv.paymentId)?.payment).toEqual({
        id: adv.paymentId,
        amountCents: 10_000,
        refundableCents: 10_000,
        paidOn: localDate(new Date()),
        onOrder: true,
        surplusCents: 0,
        orderReceivedCents: 10_000,
        orderFinalCents: 45_000,
        reversible: true,
        reverseBlockedBy: null,
        bankRefundedCents: 0,
      });
      expect(incomeOf(ledger, stray.paymentId)?.payment).toMatchObject({
        onOrder: false,
        surplusCents: null,
        orderReceivedCents: null,
        orderFinalCents: null,
        reversible: false,
        reverseBlockedBy: "no_order",
      });

      const back = await refund(tx, owner, {
        paymentId: adv.paymentId,
        amountCents: 3_000,
        expectedRefundableCents: 10_000,
      });
      ledger = await rowsOf();
      // The payment holds less and cannot be cancelled while its refund lives; the minus line can be.
      expect(incomeOf(ledger, adv.paymentId)?.payment).toMatchObject({
        refundableCents: 7_000,
        reversible: false,
        reverseBlockedBy: "has_refunds",
      });
      const line = ledger.find((e) => e.refund?.id === back.refundId);
      expect(line).toMatchObject({
        amountCents: -3_000,
        refund: { amountCents: 3_000, cancellable: true, onOrder: true },
      });
      // «ждать доплату» on an order that still waits: «Изменить решение» gets the order's money (S1e-2e).
      expect(line?.refund?.decision).toEqual({
        current: "await_payment",
        paidAgain: false,
        orderStatus: "job_scheduled",
        orderNumber: expect.any(String),
        orderReceivedCents: 7_000,
        orderFinalCents: 45_000,
      });
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        decideRefund(inner, audit, bank(), owner, {
          refundId: back.refundId,
          orderAction: "reduce_amount",
          reason: "Cliente não vai pagar de novo",
          expectedOrderAction: "await_payment",
          expectedReducedFinalCents: 42_000,
        }),
      );
      expect((await rowsOf()).find((e) => e.refund?.id === back.refundId)?.refund?.decision).toBeNull();
      // A discount cannot be cancelled, so neither can the payment it came off (S1e-2d review V1).
      const cash = await pay(tx, owner, w.orderA, "100,00", 45_000);
      await refund(tx, owner, {
        paymentId: cash.paymentId,
        amountCents: 5_000,
        expectedRefundableCents: 10_000,
        orderAction: "reduce_amount",
      });
      expect(incomeOf(await rowsOf(), cash.paymentId)?.payment).toMatchObject({
        refundableCents: 5_000,
        reversible: false,
        reverseBlockedBy: "refund_final",
      });
      // Without the owner's flag (the accountant's view) no row carries them.
      const plain = (await asOwner(tx, () => loadFinanceData(tx, new Date()))).ledger;
      expect(plain.some((e) => e.payment || e.refund)).toBe(false);
    });
  });
});

describe("a refund that lowers the order's amount or closes it (S1b-2b)", () => {
  const accrualsOf = (tx: DbExecutor, orderId: string) =>
    rows<{ amount_cents: string; base_cents: string; payout_cents: string }>(
      tx,
      sql`select a.amount_cents, a.base_cents, p.amount_cents as payout_cents
            from payout_accruals a join payouts p on p.id = a.payout_id where a.order_id = ${orderId}`,
    );
  const commissionsOf = (tx: DbExecutor, orderId: string) =>
    rows<{ kind: string; amount_cents: string; refund_id: string | null; status: string }>(
      tx,
      sql`select kind, amount_cents, refund_id, status from partner_commissions
           where order_id = ${orderId} order by created_at, kind`,
    );

  it("a discount on a paid order lowers its amount, the installer's pay, the partner's commission and the margin", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      await payModel(tx, w.installerA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const books = await booksDiff(tx);
      expect(await accrualsOf(tx, w.orderA)).toMatchObject([{ amount_cents: "18000", base_cents: "45000" }]);
      const payoutBefore = Number((await accrualsOf(tx, w.orderA))[0]!.payout_cents);

      const back = await refund(
        tx,
        owner,
        {
          paymentId: paid.paymentId,
          amountCents: 5_000,
          expectedRefundableCents: 45_000,
          orderAction: "reduce_amount",
        },
        pix,
      );
      expect(back).toMatchObject({ orderStatus: "paid", receivedCents: 40_000, dueCents: 0, unpaid: null });
      const [order] = await rows<{ status: string; final_amount_cents: string }>(
        tx,
        sql`select status, final_amount_cents from orders where id = ${w.orderA}`,
      );
      expect(order).toEqual({ status: "paid", final_amount_cents: "40000" });
      // 40 % of R$ 400,00, and the payout R$ 20,00 lower.
      const [accrual] = await accrualsOf(tx, w.orderA);
      expect(accrual).toMatchObject({ amount_cents: "16000", base_cents: "40000" });
      expect(Number(accrual!.payout_cents)).toBe(payoutBefore - 2_000);
      // 10 % of R$ 450,00 was R$ 45,00; of R$ 400,00 it is R$ 40,00: one correction naming the refund.
      expect(await commissionsOf(tx, w.orderA)).toEqual([
        { kind: "accrual", amount_cents: "4500", refund_id: null, status: "accrued" },
        { kind: "correction", amount_cents: "-500", refund_id: back.refundId, status: "accrued" },
      ]);
      const [margin] = await rows<{ revenue_cents: string }>(
        tx,
        sql`select revenue_cents from order_margins where order_id = ${w.orderA}`,
      );
      expect(margin!.revenue_cents).toBe("40000");
      // One test transaction gives every row the same now(); on the server the refund comes in a
      // later transaction than the accrual, which is how the books check reads «received then».
      await rows(
        tx,
        sql`update payment_refunds set created_at = created_at + interval '1 second' where id = ${back.refundId}`,
      );
      expect(await booksDiff(tx)).toEqual(books);
      // It changed the order: not cancelled as a mistake here.
      expect(await refundCode(unrefund(tx, owner, back.refundId, 5_000, pix))).toBe("NOT_CANCELLABLE");
    });
  });

  it("a discount on an advance lowers what Finish will ask for; the order stays scheduled", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const adv = await pay(tx, owner, w.orderB, "100,00", 45_000);
      // The new amount the screen showed is checked: another one is refused as stale, nothing saved.
      expect(
        await refundCode(
          refund(tx, owner, {
            paymentId: adv.paymentId,
            amountCents: 2_000,
            expectedRefundableCents: 10_000,
            orderAction: "reduce_amount",
            expectedReducedFinalCents: 44_000,
          }),
        ),
      ).toBe("STALE");
      expect(
        await refund(tx, owner, {
          paymentId: adv.paymentId,
          amountCents: 2_000,
          expectedRefundableCents: 10_000,
          orderAction: "reduce_amount",
          expectedReducedFinalCents: 43_000,
        }),
      ).toMatchObject({ orderStatus: "job_scheduled", receivedCents: 8_000, dueCents: 35_000 });
      // An order left with no amount is closed instead.
      expect(
        await refundCode(
          refund(tx, owner, {
            paymentId: adv.paymentId,
            amountCents: 8_000,
            expectedRefundableCents: 8_000,
            orderAction: "reduce_amount",
          }),
        ),
      ).toBe("saved");
      expect(
        await refundCode(
          refund(tx, owner, {
            paymentId: (await pay(tx, owner, w.orderB, "10,00", 35_000)).paymentId,
            amountCents: 1_000,
            expectedRefundableCents: 1_000,
            orderAction: "reduce_amount",
          }),
        ),
      ).toBe("saved");
    });
  });

  it("an advance given back in full closes the order as lost, with its other waiting refunds", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const first = await pay(tx, owner, w.orderB, "100,00", 45_000);
      const second = await pay(tx, owner, w.orderB, "50,00", 35_000);
      const waiting = await refund(tx, owner, {
        paymentId: first.paymentId,
        amountCents: 10_000,
        expectedRefundableCents: 10_000,
      });
      const books = await booksDiff(tx);
      const closed = await refund(tx, owner, {
        paymentId: second.paymentId,
        amountCents: 5_000,
        expectedRefundableCents: 5_000,
        orderAction: "close_order",
        lostReason: "chose_another",
      });
      expect(closed).toMatchObject({ orderStatus: "lost", receivedCents: 0, dueCents: 0 });
      expect(await orderOf(tx, w.orderB)).toMatchObject({ status: "lost", paid_at: null });
      const decided = await rows<{ id: string; order_action: string }>(
        tx,
        sql`select id, order_action from payment_refunds where order_id = ${w.orderB} order by created_at`,
      );
      expect(decided).toEqual([
        { id: waiting.refundId, order_action: "close_order" },
        { id: closed.refundId, order_action: "close_order" },
      ]);
      expect(await booksDiff(tx)).toEqual(books);
    });
  });

  it("a paid order given back in full is closed and loses its unpaid shares", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      await payModel(tx, w.installerA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const whole = { paymentId: paid.paymentId, amountCents: 45_000, expectedRefundableCents: 45_000 };

      const books = await booksDiff(tx);
      const closed = await refund(
        tx,
        owner,
        { ...whole, orderAction: "close_order", lostReason: "too_expensive" },
        pix,
      );
      expect(closed).toMatchObject({ orderStatus: "lost" });
      expect(await orderOf(tx, w.orderA)).toMatchObject({ status: "lost", paid_at: null });
      expect(await moneyOf(tx, w.orderA)).toEqual({ accruals: "0", live_commissions: "0", margins: "0" });
      expect(await booksDiff(tx)).toEqual(books);
    });
  });

  it("an order waiting for its money, all of it given back, is closed although the board would refuse it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const advance = await pay(tx, owner, w.orderA, "300,00", 45_000, pix);
      await finishA(tx, w, pix);
      expect(await orderStatusOf(tx, w.orderA)).toBe("partially_paid");
      const closed = await refund(
        tx,
        owner,
        {
          paymentId: advance.paymentId,
          amountCents: 30_000,
          expectedRefundableCents: 30_000,
          orderAction: "close_order",
          lostReason: "postponed",
        },
        pix,
      );
      expect(closed.orderStatus).toBe("lost");
      expect(closed.closedChargeTxid).not.toBeNull();
    });
  });

  it("a discount never takes the amount below what the client keeps paid", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      await payModel(tx, w.installerA);
      const pix = bank();
      // R$ 550,00 on an order of R$ 450,00: an advance refunded by mistake, paid again, the
      // refund cancelled. Finish then finds the order paid.
      const first = await pay(tx, owner, w.orderA, "100,00", 45_000, pix);
      const mistake = await refund(
        tx,
        owner,
        { paymentId: first.paymentId, amountCents: 10_000, expectedRefundableCents: 10_000 },
        pix,
      );
      const second = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      await unrefund(tx, owner, mistake.refundId, 10_000, pix);
      await finishA(tx, w, pix);
      expect(await orderStatusOf(tx, w.orderA)).toBe("paid");

      // R$ 150,00 back as a discount: the client keeps R$ 400,00 paid, so the amount is 400, not 300.
      const back = await refund(
        tx,
        owner,
        {
          paymentId: second.paymentId,
          amountCents: 15_000,
          expectedRefundableCents: 45_000,
          orderAction: "reduce_amount",
        },
        pix,
      );
      expect(back).toMatchObject({ orderStatus: "paid", receivedCents: 40_000, dueCents: 0 });
      const [order] = await rows<{ final_amount_cents: string }>(
        tx,
        sql`select final_amount_cents from orders where id = ${w.orderA}`,
      );
      expect(order!.final_amount_cents).toBe("40000");
      // 40 % and 10 % of R$ 400,00.
      expect(await accrualsOf(tx, w.orderA)).toMatchObject([{ amount_cents: "16000", base_cents: "40000" }]);
      expect(await commissionsOf(tx, w.orderA)).toEqual([
        { kind: "accrual", amount_cents: "4500", refund_id: null, status: "accrued" },
        { kind: "correction", amount_cents: "-500", refund_id: back.refundId, status: "accrued" },
      ]);
    });
  });

  it("a discount of a few centavos that leaves the commission as it was writes no correction and the books agree", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const books = await booksDiff(tx);
      // 10 % of R$ 449,96 rounds to R$ 45,00 again.
      const back = await refund(
        tx,
        owner,
        {
          paymentId: paid.paymentId,
          amountCents: 4,
          expectedRefundableCents: 45_000,
          orderAction: "reduce_amount",
        },
        pix,
      );
      expect(back.orderStatus).toBe("paid");
      expect((await commissionsOf(tx, w.orderA)).map((c) => c.kind)).toEqual(["accrual"]);
      await rows(
        tx,
        sql`update payment_refunds set created_at = created_at + interval '1 second' where id = ${back.refundId}`,
      );
      expect(await booksDiff(tx)).toEqual(books);
    });
  });

  it("a discount of all the money a partly paid order had makes it wait for its money again", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const advance = await pay(tx, owner, w.orderA, "100,00", 45_000, pix);
      await finishA(tx, w, pix);
      expect(await orderStatusOf(tx, w.orderA)).toBe("partially_paid");
      const back = await refund(
        tx,
        owner,
        {
          paymentId: advance.paymentId,
          amountCents: 10_000,
          expectedRefundableCents: 10_000,
          orderAction: "reduce_amount",
        },
        pix,
      );
      expect(back).toMatchObject({ orderStatus: "awaiting_payment", receivedCents: 0, dueCents: 35_000 });
      // The order's deferred checks hold now, not only at the commit of this test's transaction.
      await rows(tx, sql`set constraints all immediate`);
      expect(await orderStatusOf(tx, w.orderA)).toBe("awaiting_payment");
    });
  });

  it("a discount that would take the partner's total below zero is refused; a refund's own correction goes with its accrual", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const [accrual] = await rows<{ id: string }>(
        tx,
        sql`select id from partner_commissions where order_id = ${w.orderA} and kind = 'accrual'`,
      );
      await withAudit(tx, ctxOf(owner), (i, a) =>
        correctPartnerCommission(i, a, owner, {
          commissionId: accrual!.id,
          amountCents: -4_200,
          reason: "Acordo com o parceiro",
          expectedOrderTotalCents: 4_500,
        }),
      );
      const discount = {
        paymentId: paid.paymentId,
        amountCents: 5_000,
        expectedRefundableCents: 45_000,
        orderAction: "reduce_amount" as const,
      };
      // R$ 45,00 − R$ 42,00 leaves R$ 3,00; a discount of R$ 50,00 takes R$ 5,00 off.
      expect(await refundCode(refund(tx, owner, discount, pix))).toBe("PARTNER_BELOW_ZERO");
      // A smaller one takes R$ 2,00 off and is written.
      const small = await refund(tx, owner, { ...discount, amountCents: 2_000 }, pix);
      expect(small.orderStatus).toBe("paid");

      // The rest goes back and the order waits for it: the owner's correction is listed to enter
      // again, the refund's own one is cancelled without being listed.
      await refund(
        tx,
        owner,
        { paymentId: paid.paymentId, amountCents: 43_000, expectedRefundableCents: 43_000 },
        pix,
      );
      expect((await commissionsOf(tx, w.orderA)).map((c) => [c.kind, c.amount_cents, c.status])).toEqual([
        ["accrual", "4500", "cancelled"],
        ["correction", "-4200", "cancelled"],
        ["correction", "-200", "cancelled"],
      ]);
      const [listed] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events
             where entity_type = 'order' and entity_id = ${w.orderA} and summary_ru like '%внесите их снова%'`,
      );
      expect(listed!.summary_ru).toContain("−R$ 42,00");
      expect(listed!.summary_ru).not.toContain("R$ 2,00");
    });
  });

  it("a stray Pix sent back in full leaves the inbox; cancelling that refund puts it back", async () => {
    await inWorld(async (tx, w) => {
      void w;
      const owner = await ownerOf(tx);
      const stray = await strayPix(tx, 20_000);
      const inbox = () =>
        rows<{ resolved: boolean; note: string | null }>(
          tx,
          sql`select resolved_at is not null as resolved, resolution_note as note
                from unmatched_payments where id = ${stray.unmatchedId}`,
        ).then((r) => r[0]!);
      const part = await refund(tx, owner, {
        paymentId: stray.paymentId,
        amountCents: 5_000,
        expectedRefundableCents: 20_000,
        method: "pix",
        orderAction: "none",
      });
      expect(await inbox()).toMatchObject({ resolved: false });
      const rest = await refund(tx, owner, {
        paymentId: stray.paymentId,
        amountCents: 15_000,
        expectedRefundableCents: 15_000,
        method: "pix",
        orderAction: "none",
      });
      expect(await inbox()).toMatchObject({ resolved: true });
      expect((await inbox()).note).toMatch(/^возвращён клиенту целиком/);
      await unrefund(tx, owner, rest.refundId, 15_000);
      expect(await inbox()).toEqual({ resolved: false, note: null });
      void part;
    });
  });
});

describe("a later decision on a refund: an order that waits is lowered or closed (S1b-2c)", () => {
  const decide = (
    tx: DbExecutor,
    actor: string,
    request: Partial<DecideRefundRequest> & Pick<DecideRefundRequest, "refundId" | "orderAction">,
    provider = bank(),
  ) =>
    withAudit(tx, ctxOf(actor), (inner, audit) =>
      decideRefund(inner, audit, provider, actor, {
        reason: "Cliente não vai pagar de novo",
        expectedOrderAction: "await_payment",
        ...request,
      }),
    );
  const sharesOf = (tx: DbExecutor, orderId: string) =>
    rows<{ installer: string | null; partner: string | null }>(
      tx,
      sql`select (select sum(amount_cents) from payout_accruals where order_id = ${orderId})::text as installer,
                 (select sum(amount_cents) from partner_commissions
                   where order_id = ${orderId} and status <> 'cancelled')::text as partner`,
    ).then((r) => r[0]!);
  const pixCharge = (tx: DbExecutor, owner: string, orderId: string, provider: InterMockAdapter) =>
    withAudit(tx, ctxOf(owner), async (inner, audit) => {
      await setRowScope(inner, systemScope);
      const [order] = await inner.select().from(schema.orders).where(eq(schema.orders.id, orderId));
      return ensureOrderCharge(inner, audit, provider, order!, new Date());
    });
  const finalOf = (tx: DbExecutor, orderId: string) =>
    rows<{ final_amount_cents: string }>(
      tx,
      sql`select final_amount_cents from orders where id = ${orderId}`,
    ).then((r) => Number(r[0]!.final_amount_cents));

  it("a paid order given back in full, then waiting, is closed later; nothing is taken twice", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      await payModel(tx, w.installerA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const back = await refund(
        tx,
        owner,
        { paymentId: paid.paymentId, amountCents: 45_000, expectedRefundableCents: 45_000 },
        pix,
      );
      expect(back.orderStatus).toBe("awaiting_payment");
      expect(await sharesOf(tx, w.orderA)).toEqual({ installer: null, partner: null });
      const books = await booksDiff(tx);

      const closed = await decide(
        tx,
        owner,
        { refundId: back.refundId, orderAction: "close_order", lostReason: "chose_another" },
        pix,
      );
      expect(closed).toMatchObject({ orderStatus: "lost", receivedCents: 0, dueCents: 0, paid: null });
      expect(await orderOf(tx, w.orderA)).toEqual({ status: "lost", paid_at: null });
      expect(await sharesOf(tx, w.orderA)).toEqual({ installer: null, partner: null });
      const [decided] = await rows<{ order_action: string; decided_by: string; reason: string }>(
        tx,
        sql`select order_action, decided_by, reason from payment_refunds where id = ${back.refundId}`,
      );
      // The refund keeps the reason it was recorded with; the decision's own is in the journal.
      expect(decided).toEqual({
        order_action: "close_order",
        decided_by: owner,
        reason: "Cliente pediu de volta",
      });
      expect(await booksDiff(tx)).toEqual(books);
      // Decided once: a second decision, and a cancel, are refused.
      expect(
        await refundCode(decide(tx, owner, { refundId: back.refundId, orderAction: "reduce_amount" }, pix)),
      ).toBe("STALE");
      expect(await refundCode(unrefund(tx, owner, back.refundId, 45_000, pix))).toBe("NOT_CANCELLABLE");
    });
  });

  it("a part given back and waiting becomes a discount: the order is paid on its new amount and accrues once", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      await payModel(tx, w.installerA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const back = await refund(
        tx,
        owner,
        { paymentId: paid.paymentId, amountCents: 10_000, expectedRefundableCents: 45_000 },
        pix,
      );
      expect(back).toMatchObject({ orderStatus: "partially_paid", receivedCents: 35_000 });
      const books = await booksDiff(tx);

      const lowered = await decide(tx, owner, { refundId: back.refundId, orderAction: "reduce_amount" }, pix);
      expect(lowered).toMatchObject({ orderStatus: "paid", receivedCents: 35_000, dueCents: 0 });
      expect(lowered.paid).not.toBeNull();
      expect(await finalOf(tx, w.orderA)).toBe(35_000);
      // A fresh accrual on R$ 350,00: 40 % and 10 %, once.
      expect(await sharesOf(tx, w.orderA)).toEqual({ installer: "14000", partner: "3500" });
      const [margin] = await rows<{ revenue_cents: string }>(
        tx,
        sql`select revenue_cents from order_margins where order_id = ${w.orderA}`,
      );
      expect(margin!.revenue_cents).toBe("35000");
      expect(await booksDiff(tx)).toEqual(books);
      expect(await refundCode(unrefund(tx, owner, back.refundId, 10_000, pix))).toBe("NOT_CANCELLABLE");
    });
  });

  it("an advance given back lowers the agreed amount later; the order stays scheduled", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const adv = await pay(tx, owner, w.orderB, "100,00", 45_000);
      const back = await refund(tx, owner, {
        paymentId: adv.paymentId,
        amountCents: 10_000,
        expectedRefundableCents: 10_000,
      });
      // The new amount the screen showed is checked: another one is stale, nothing is decided.
      expect(
        await refundCode(
          decide(tx, owner, {
            refundId: back.refundId,
            orderAction: "reduce_amount",
            expectedReducedFinalCents: 45_000,
          }),
        ),
      ).toBe("STALE");
      expect(
        await decide(tx, owner, {
          refundId: back.refundId,
          orderAction: "reduce_amount",
          expectedReducedFinalCents: 35_000,
        }),
      ).toMatchObject({
        orderStatus: "job_scheduled",
        receivedCents: 0,
        dueCents: 35_000,
        closedChargeTxid: null,
      });
      expect(await finalOf(tx, w.orderB)).toBe(35_000);
    });
  });

  it("a bank refund not decided yet takes any of the three; the order's QR with the old amount is withdrawn", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const advance = await pay(tx, owner, w.orderA, "300,00", 45_000, pix);
      await finishA(tx, w, pix);
      const back = await refund(
        tx,
        owner,
        { paymentId: advance.paymentId, amountCents: 10_000, expectedRefundableCents: 30_000 },
        pix,
      );
      // As S1d books a devolução that waits for the owner: the bank's row, no decision yet.
      await rows(
        tx,
        sql`update payment_refunds set source = 'bank', bank_refund_id = 'D00000000TESTE01', method = null,
              recorded_by = null, order_action = null, decided_by = null, decided_at = null, reason = null
            where id = ${back.refundId}`,
      );
      await pixCharge(tx, owner, w.orderA, pix);
      const waits = await decide(
        tx,
        owner,
        { refundId: back.refundId, orderAction: "await_payment", expectedOrderAction: null },
        pix,
      );
      expect(waits).toMatchObject({ orderStatus: "partially_paid", receivedCents: 20_000, dueCents: 25_000 });
      // The QR already asks for the R$ 250,00 due: it stays for the client to pay.
      expect(waits.closedChargeTxid).toBeNull();
      const [decided] = await rows<{ order_action: string; reason: string }>(
        tx,
        sql`select order_action, reason from payment_refunds where id = ${back.refundId}`,
      );
      expect(decided).toEqual({ order_action: "await_payment", reason: "Cliente não vai pagar de novo" });
      // «Ждать доплату» can still become a discount.
      expect(
        await decide(tx, owner, { refundId: back.refundId, orderAction: "reduce_amount" }, pix),
      ).toMatchObject({
        orderStatus: "partially_paid",
        dueCents: 15_000,
        closedChargeTxid: expect.any(String),
      });
    });
  });

  it("a bank refund on an order paid again before the owner decided takes «ждать доплату» and leaves the nightly list", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const back = await refund(
        tx,
        owner,
        { paymentId: paid.paymentId, amountCents: 10_000, expectedRefundableCents: 45_000 },
        pix,
      );
      await rows(
        tx,
        sql`update payment_refunds set source = 'bank', bank_refund_id = 'D00000000TESTE02', method = null,
              recorded_by = null, order_action = null, decided_by = null, decided_at = null, reason = null,
              refunded_at = now() - interval '8 days'
            where id = ${back.refundId}`,
      );
      // The client pays the R$ 100,00 again before the owner looks.
      await pay(tx, owner, w.orderA, "100,00", 10_000, pix);
      expect(await orderStatusOf(tx, w.orderA)).toBe("paid");
      const ask = { refundId: back.refundId, expectedOrderAction: null };
      expect(await refundCode(decide(tx, owner, { ...ask, orderAction: "reduce_amount" }, pix))).toBe(
        "NOT_DECIDABLE",
      );
      expect(
        await refundCode(
          decide(tx, owner, { ...ask, orderAction: "close_order", lostReason: "postponed" }, pix),
        ),
      ).toBe("NOT_DECIDABLE");
      expect(await decide(tx, owner, { ...ask, orderAction: "await_payment" }, pix)).toMatchObject({
        orderStatus: "paid",
        receivedCents: 45_000,
        dueCents: 0,
        closedChargeTxid: null,
        paid: null,
      });
      expect((await checkBooks(tx)).byKind.refund_undecided ?? 0).toBe(0);
    });
  });

  it("two bank refunds not decided yet: closing the order on one closes the other with it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const advance = await pay(tx, owner, w.orderA, "300,00", 45_000, pix);
      await finishA(tx, w, pix);
      const ids: string[] = [];
      for (const [cents, holds] of [
        [10_000, 30_000],
        [20_000, 20_000],
      ] as const)
        ids.push(
          (
            await refund(
              tx,
              owner,
              { paymentId: advance.paymentId, amountCents: cents, expectedRefundableCents: holds },
              pix,
            )
          ).refundId,
        );
      await rows(
        tx,
        sql`update payment_refunds set source = 'bank', bank_refund_id = 'D' || left(replace(id::text, '-', ''), 15),
              method = null, recorded_by = null, order_action = null, decided_by = null, decided_at = null, reason = null
            where order_id = ${w.orderA}`,
      );
      expect(
        await decide(
          tx,
          owner,
          {
            refundId: ids[0]!,
            orderAction: "close_order",
            lostReason: "chose_another",
            expectedOrderAction: null,
          },
          pix,
        ),
      ).toMatchObject({ orderStatus: "lost" });
      expect(
        await rows<{ order_action: string; decided: boolean }>(
          tx,
          sql`select order_action, decided_by is not null as decided from payment_refunds
               where order_id = ${w.orderA} order by amount_cents`,
        ),
      ).toEqual([
        { order_action: "close_order", decided: true },
        { order_action: "close_order", decided: true },
      ]);
    });
  });

  it("refuses a final decision, a closed refund, an order that still holds money, no amount left and anyone but the owner", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const [manager] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status) values ('Gerente', 'gerente.s1b2c@test.example', 'manager', 'active') returning id`,
      );
      const pix = bank();
      const advance = await pay(tx, owner, w.orderA, "300,00", 45_000, pix);
      await finishA(tx, w, pix);
      const part = await refund(
        tx,
        owner,
        { paymentId: advance.paymentId, amountCents: 10_000, expectedRefundableCents: 30_000 },
        pix,
      );
      const ask = {
        refundId: part.refundId,
        orderAction: "close_order" as const,
        lostReason: "postponed" as const,
      };
      expect(await refundCode(decide(tx, manager!.id, ask, pix))).toBe("FORBIDDEN");
      expect(await refundCode(decide(tx, owner, { ...ask, lostReason: undefined }, pix))).toBe("INVALID");
      expect(await refundCode(decide(tx, owner, { ...ask, reason: "não" }, pix))).toBe("INVALID");
      // R$ 200,00 are still held: closing waits for them to go back.
      expect(await refundCode(decide(tx, owner, ask, pix))).toBe("ACTION");
      // A refund shown with another decision is stale.
      expect(
        await refundCode(
          decide(tx, owner, { ...ask, orderAction: "reduce_amount", expectedOrderAction: null }, pix),
        ),
      ).toBe("STALE");

      // One decided as «ничего» (money above the amount given back) is final.
      const extra = await pay(tx, owner, w.orderB, "450,00", 45_000);
      const mistake = await refund(tx, owner, {
        paymentId: extra.paymentId,
        amountCents: 45_000,
        expectedRefundableCents: 45_000,
      });
      const again = await pay(tx, owner, w.orderB, "450,00", 45_000);
      await unrefund(tx, owner, mistake.refundId, 45_000);
      const nothing = await refund(tx, owner, {
        paymentId: again.paymentId,
        amountCents: 45_000,
        expectedRefundableCents: 45_000,
        orderAction: "none",
      });
      expect(
        await refundCode(
          decide(tx, owner, {
            refundId: nothing.refundId,
            orderAction: "reduce_amount",
            expectedOrderAction: "none" as never,
          }),
        ),
      ).toBe("NOT_DECIDABLE");

      // All of it back with «ждать доплату»: lowering the amount by it would leave nothing.
      const rest = await refund(
        tx,
        owner,
        { paymentId: advance.paymentId, amountCents: 20_000, expectedRefundableCents: 20_000 },
        pix,
      );
      const first = await refund(
        tx,
        owner,
        {
          paymentId: (await pay(tx, owner, w.orderA, "450,00", 45_000, pix)).paymentId,
          amountCents: 45_000,
          expectedRefundableCents: 45_000,
        },
        pix,
      );
      expect(
        await refundCode(decide(tx, owner, { refundId: first.refundId, orderAction: "reduce_amount" }, pix)),
      ).toBe("ACTION");

      // Once the client paid the order again, the earlier decisions are final.
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      expect(await orderStatusOf(tx, w.orderA)).toBe("paid");
      expect(
        await refundCode(decide(tx, owner, { refundId: rest.refundId, orderAction: "reduce_amount" }, pix)),
      ).toBe("NOT_DECIDABLE");
      // A refund cancelled as a mistake has no decision to change.
      await unrefund(tx, owner, part.refundId, 10_000, pix);
      expect(
        await refundCode(decide(tx, owner, { refundId: part.refundId, orderAction: "reduce_amount" }, pix)),
      ).toBe("STALE");
    });
  });
});
