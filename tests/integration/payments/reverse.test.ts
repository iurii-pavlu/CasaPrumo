import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ManualPaymentDraft } from "@/features/finance/manual-payment";
import { systemContext, withAudit, type DbExecutor } from "@/server/audit";
import { setRowScope, systemScope } from "@/server/access/rows";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { bookPix } from "@/server/payments/booking";
import { recordManualPayment } from "@/server/payments/manual";
import { matchUnmatchedPix } from "@/server/payments/match";
import { reversePayment, ReversalError } from "@/server/payments/reverse";
import type { ReceivedPix } from "@/server/payments/types";
import { moveOrder } from "@/server/orders/moves";
import {
  cancelPartnerCommission,
  correctPartnerCommission,
  payPartnerCommissions,
} from "@/server/partners/commissions";
import { payInstallerPayout } from "@/server/payouts/payouts";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run, type World } from "../installer/world";

// S1a on a real PostgreSQL, as the app role with row-level security: the owner
// cancels a payment recorded by mistake, with a reason. A payment typed by hand
// turns `reversed` and leaves the books; a Pix matched from the inbox goes back
// there. The order's state follows its confirmed payments, and an order that is
// no longer paid loses its unpaid installer pay, its unpaid partner commission
// and its margin; what was already paid out stays and is reported. Recording the
// right payment then pays the order again without accruing twice. Refused: a Pix
// booked from its own QR, an order marked paid by hand, a stale figure, a short
// reason, someone other than the owner. The database refuses a cancel without
// its reason and refunds above their payment.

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

const commissionsOf = (tx: DbExecutor, orderId: string) =>
  rows<{ id: string; kind: string; status: string; rate_bp: number; amount_cents: string }>(
    tx,
    sql`select id, kind, status, rate_bp, amount_cents from partner_commissions where order_id = ${orderId} order by created_at, id`,
  );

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

const payoutCents = (tx: DbExecutor, payoutId: string) =>
  rows<{ amount_cents: string }>(tx, sql`select amount_cents from payouts where id = ${payoutId}`).then((r) =>
    Number(r[0]!.amount_cents),
  );

let seq = 0;
/** A Pix to the key, booked as the webhook would: it lands in the inbox. */
async function strayPix(tx: DbExecutor, amountCents: number) {
  seq += 1;
  const pix: ReceivedPix = {
    e2eId: `E00000000202612230100REVS${String(seq).padStart(7, "0")}`,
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

describe("a payment recorded by mistake (S1a)", () => {
  it("an advance typed by hand is cancelled: reversed with its reason, out of the books, the order still scheduled", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const advance = await pay(tx, owner, w.orderA, "100,00", 45_000);

      const result = await reverse(tx, owner, advance.paymentId, 10_000, "  Valor   digitado errado ");
      expect(result).toMatchObject({
        outcome: "reversed",
        orderStatus: "job_scheduled",
        confirmedCents: 0,
        dueCents: 45_000,
        unpaid: null,
      });
      const [payment] = await rows<{ status: string; reversed_by: string; reversal_reason: string }>(
        tx,
        sql`select status, reversed_by, reversal_reason from payments where id = ${advance.paymentId}`,
      );
      expect(payment).toEqual({
        status: "reversed",
        reversed_by: owner,
        reversal_reason: "Valor digitado errado",
      });
      const [income] = await rows<{ deleted: boolean }>(
        tx,
        sql`select deleted_at is not null as deleted from ledger_entries where payment_id = ${advance.paymentId}`,
      );
      expect(income!.deleted).toBe(true);
      expect(await orderStatusOf(tx, w.orderA)).toBe("job_scheduled");
      const journal = await rows<{ entity_type: string; summary_ru: string }>(
        tx,
        sql`select entity_type, summary_ru from audit_events where entity_id in (${advance.paymentId}, (select id::text from ledger_entries where payment_id = ${advance.paymentId}))
            and summary_ru ~ 'отмен' order by seq`,
      );
      expect(journal.map((j) => j.entity_type)).toEqual(["payment", "ledger_entry"]);
      expect(journal[0]!.summary_ru).toMatch(
        /^Запись оплаты по заказу #\d{4} отменена \(наличные R\$ 100,00\): Valor digitado errado$/,
      );

      // The right advance is recorded again on the full amount due.
      expect((await pay(tx, owner, w.orderA, "150,00", 45_000)).confirmedCents).toBe(15_000);
      // A cancelled payment cannot be cancelled twice.
      expect(await code(reverse(tx, owner, advance.paymentId, 10_000))).toBe("STALE");
    });
  });

  it("a paid order loses its unpaid pay, commission and margin; the right payment pays it again once", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await payModel(tx, w.installerA);
      await partnerOf(tx, w.orderA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix, "transfer");
      expect(paid.orderStatus).toBe("paid");
      expect(await moneyOf(tx, w.orderA)).toEqual({ accruals: "1", live_commissions: "1", margins: "1" });
      const [accrual] = await rows<{ payout_id: string }>(
        tx,
        sql`select payout_id from payout_accruals where order_id = ${w.orderA}`,
      );
      const withPay = await payoutCents(tx, accrual!.payout_id);

      const result = await reverse(tx, owner, paid.paymentId, 45_000, "Transferência era de outro cliente");
      expect(result).toMatchObject({ orderStatus: "awaiting_payment", confirmedCents: 0, dueCents: 45_000 });
      expect(result.unpaid).toMatchObject({
        pay: { removed: [{ amountCents: 18_000 }], paid: [] },
        commissions: { cancelled: [{ kind: "accrual", amountCents: 4_500 }], paidCents: 0 },
        marginRemoved: true,
      });
      expect(await orderOf(tx, w.orderA)).toEqual({ status: "awaiting_payment", paid_at: null });
      expect(await moneyOf(tx, w.orderA)).toEqual({ accruals: "0", live_commissions: "0", margins: "0" });
      expect(await payoutCents(tx, accrual!.payout_id)).toBe(withPay - 18_000);

      // The right payment pays the order again: one accrual, one live commission, one margin.
      const again = await pay(tx, owner, w.orderA, "450,00", 45_000, pix, "cash");
      expect(again.orderStatus).toBe("paid");
      expect(await moneyOf(tx, w.orderA)).toEqual({ accruals: "1", live_commissions: "1", margins: "1" });
      expect(await payoutCents(tx, accrual!.payout_id)).toBe(withPay);
    });
  });

  it("pay already paid out stays and is reported; paying the order again accrues nothing twice", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await payModel(tx, w.installerA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const [payout] = await rows<{ id: string; amount_cents: string }>(
        tx,
        sql`select p.id, p.amount_cents from payouts p join payout_accruals a on a.payout_id = p.id where a.order_id = ${w.orderA}`,
      );
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        payInstallerPayout(inner, audit, owner, {
          payoutId: payout!.id,
          expectedAmountCents: Number(payout!.amount_cents),
          method: "pix",
          paidOn: localDate(new Date()),
        }),
      );

      const result = await reverse(tx, owner, paid.paymentId, 45_000);
      expect(result.unpaid!.pay).toMatchObject({ removed: [], paid: [{ amountCents: 18_000 }] });
      const [note] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${w.orderA} and summary_ru ~ 'Переплата' order by seq desc limit 1`,
      );
      expect(note!.summary_ru).toMatch(
        /больше не оплачен, но уже выплачено по нему: .* R\$ 180,00\. Переплата записана и ждёт решения владельца$/,
      );

      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const accruals = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from payout_accruals where order_id = ${w.orderA}`,
      );
      expect(accruals[0]!.n).toBe("1");
    });
  });

  it("cancelling one of two advances keeps the other and the order scheduled", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const first = await pay(tx, owner, w.orderA, "300,00", 45_000);
      await pay(tx, owner, w.orderA, "150,00", 15_000);
      // The second advance was typed by mistake.
      const second = (
        await rows<{ id: string }>(
          tx,
          sql`select id from payments where order_id = ${w.orderA} and status = 'confirmed' and amount_cents = 15000`,
        )
      )[0]!.id;
      const result = await reverse(tx, owner, second, 15_000);
      expect(result).toMatchObject({
        orderStatus: "job_scheduled",
        confirmedCents: 30_000,
        dueCents: 15_000,
      });
      expect(await code(reverse(tx, owner, first.paymentId, 99_999))).toBe("STALE");
    });
  });

  it("a Pix matched from the inbox to the wrong order goes back to the inbox and is matched again", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const stray = await strayPix(tx, 20_000);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        matchUnmatchedPix(inner, audit, bank(), owner, {
          unmatchedId: stray.unmatchedId,
          orderId: w.orderB,
          expectedDueCents: 45_000,
        }),
      );

      const result = await reverse(tx, owner, stray.paymentId, 20_000, "Pix era do pedido da Ana");
      expect(result).toMatchObject({ outcome: "unmatched", orderStatus: "job_scheduled", confirmedCents: 0 });
      const [state] = await rows<{
        order_id: string | null;
        status: string;
        resolved_at: Date | null;
        ledger_order: string | null;
        description: string;
        deleted: boolean;
      }>(
        tx,
        sql`select p.order_id, p.status, u.resolved_at, l.order_id as ledger_order, l.description, l.deleted_at is not null as deleted
              from payments p join unmatched_payments u on u.payment_id = p.id join ledger_entries l on l.payment_id = p.id
             where p.id = ${stray.paymentId}`,
      );
      expect(state).toEqual({
        order_id: null,
        status: "confirmed",
        resolved_at: null,
        ledger_order: null,
        description: "Pix без заказа · Joana S.",
        deleted: false,
      });
      // Not on an order any more: nothing to cancel.
      expect(await code(reverse(tx, owner, stray.paymentId, 20_000))).toBe("NOT_MATCHED");

      const matched = await withAudit(tx, ctxOf(owner), (inner, audit) =>
        matchUnmatchedPix(inner, audit, bank(), owner, {
          unmatchedId: stray.unmatchedId,
          orderId: w.orderA,
          expectedDueCents: 45_000,
        }),
      );
      expect(matched.confirmedCents).toBe(20_000);
    });
  });

  it("refuses a Pix from its own QR, an order marked paid by hand, a short reason and anyone but the owner", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const finished = await finishA(tx, w, pix);
      const txid =
        (finished as { charge?: { txid: string } }).charge?.txid ??
        (
          await rows<{ txid: string }>(
            tx,
            sql`select txid from pix_charges where order_id = ${w.orderA} and status = 'active'`,
          )
        )[0]!.txid;
      const booked = await bookPix(
        tx,
        systemContext("webhook"),
        {
          e2eId: "E00000000202612230100REVSQR00001",
          txid,
          amountCents: 45_000,
          paidAt: new Date(),
          pixKey: "mock-pix-key@casaprumo.invalid",
          payerInfo: null,
          payerNameMasked: "Beatriz R.",
          refunds: [],
        },
        { provider: "mock", source: "webhook" },
      );
      if (booked.kind !== "booked") throw new Error(`expected a booked Pix, got ${booked.kind}`);
      expect(await code(reverse(tx, owner, booked.paymentId, 45_000))).toBe("BANK_PIX");

      const advance = await pay(tx, owner, w.orderB, "100,00", 45_000);
      expect(await code(reverse(tx, owner, advance.paymentId, 10_000, "erro"))).toBe("INVALID");
      const [manager] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status) values ('Gerente', 'gerente.s1a@test.example', 'manager', 'active') returning id`,
      );
      expect(await code(reverse(tx, manager!.id, advance.paymentId, 10_000))).toBe("FORBIDDEN");

      // Marked paid by hand with money missing: its payments wait for the refund rules (S1b).
      const label = (
        await rows<{ n: number }>(tx, sql`select number as n from orders where id = ${w.orderB}`)
      )[0]!.n;
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        moveOrder(inner, audit, bank(), owner, {
          orderNumber: `#${String(label).padStart(4, "0")}`,
          draft: {
            from: "job_scheduled",
            to: "paid",
            overrideReason: "Cliente paga o resto na semana que vem",
          },
        }),
      );
      expect(await code(reverse(tx, owner, advance.paymentId, 10_000))).toBe("OVERRIDE_ORDER");
      expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
    });
  });

  it("the owner's correction of a paid accrual stays; the order paid again keeps the partner at 35,00", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const partnerId = await partnerOf(tx, w.orderA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const [accrual] = await commissionsOf(tx, w.orderA);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        payPartnerCommissions(inner, audit, owner, {
          partnerId,
          commissionIds: [accrual!.id],
          expectedTotalCents: 4_500,
          method: "pix",
          paidOn: localDate(new Date()),
        }),
      );
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        correctPartnerCommission(inner, audit, owner, {
          commissionId: accrual!.id,
          amountCents: -1_000,
          reason: "Desconto combinado com o parceiro",
          expectedOrderTotalCents: 4_500,
        }),
      );

      const result = await reverse(tx, owner, paid.paymentId, 45_000);
      expect(result.unpaid!.commissions).toMatchObject({
        cancelled: [],
        droppedCorrections: [],
        keptCorrections: [{ amountCents: -1_000 }],
        paidCents: 4_500,
      });
      // The partner is paused now: the paid accrual still stands, so nothing is said about terms.
      await rows(tx, sql`update partners set status = 'paused' where id = ${partnerId}`);
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const notes = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from audit_events where entity_id = ${w.orderA} and summary_ru ~ 'комиссия партнёру .* не начислена'`,
      );
      expect(notes[0]!.n).toBe("0");
      const live = await commissionsOf(tx, w.orderA);
      expect(
        live.filter((c) => c.status !== "cancelled").map((c) => [c.kind, c.status, c.amount_cents]),
      ).toEqual([
        ["accrual", "paid", "4500"],
        ["correction", "accrued", "-1000"],
      ]);
    });
  });

  it("an unpaid accrual goes with the owner's corrections, said on the order; the new accrual is full", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const [accrual] = await commissionsOf(tx, w.orderA);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        correctPartnerCommission(inner, audit, owner, {
          commissionId: accrual!.id,
          amountCents: -1_000,
          reason: "Desconto combinado com o parceiro",
          expectedOrderTotalCents: 4_500,
        }),
      );

      const result = await reverse(tx, owner, paid.paymentId, 45_000);
      expect(result.unpaid!.commissions).toMatchObject({
        cancelled: [
          { kind: "correction", amountCents: -1_000 },
          { kind: "accrual", amountCents: 4_500 },
        ],
        droppedCorrections: [{ amountCents: -1_000 }],
        keptCorrections: [],
        paidCents: 0,
      });
      const marked = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from partner_commissions where order_id = ${w.orderA} and cancelled_by_payment_id = ${paid.paymentId}`,
      );
      expect(marked[0]!.n).toBe("2");
      const [note] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${w.orderA} and summary_ru ~ 'корректировки комиссии' order by seq desc limit 1`,
      );
      expect(note!.summary_ru).toMatch(/сняты вместе с неоплаченной комиссией \(−R\$ 10,00\)/);

      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const live = (await commissionsOf(tx, w.orderA)).filter((c) => c.status !== "cancelled");
      expect(live.map((c) => [c.kind, c.amount_cents])).toEqual([["accrual", "4500"]]);
    });
  });

  it("paid again on the same day, the partner keeps the rate of the cancelled accrual though terms changed", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const partnerId = await partnerOf(tx, w.orderA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      // The terms change and the partner is paused after the money came.
      await rows(tx, sql`update partners set commission_bp = 500, status = 'paused' where id = ${partnerId}`);

      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const live = (await commissionsOf(tx, w.orderA)).filter((c) => c.status !== "cancelled");
      expect(live.map((c) => [c.kind, c.rate_bp, c.amount_cents])).toEqual([["accrual", 1000, "4500"]]);
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_type = 'partner_commission' and entity_id = ${live[0]!.id}`,
      );
      expect(entry!.summary_ru).toMatch(/на условиях прежнего начисления от \d{2}\.\d{2}\.\d{4}$/);
    });
  });

  it("withdraws the QR that shows the old amount: a cancelled advance makes the whole amount due", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const advance = await pay(tx, owner, w.orderA, "300,00", 45_000, pix);
      await finishA(tx, w, pix);
      const [before] = await rows<{ txid: string; amount_cents: string }>(
        tx,
        sql`select txid, amount_cents from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      expect(Number(before!.amount_cents)).toBe(15_000);

      const result = await reverse(
        tx,
        owner,
        advance.paymentId,
        30_000,
        "Adiantamento era de outro pedido",
        pix,
      );
      expect(result).toMatchObject({
        orderStatus: "awaiting_payment",
        dueCents: 45_000,
        closedChargeTxid: before!.txid,
      });
      const active = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      expect(active[0]!.n).toBe("0");
      // Finish again is the «new QR» button: a QR for the whole R$ 450,00.
      await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      const [after] = await rows<{ amount_cents: string }>(
        tx,
        sql`select amount_cents from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      expect(Number(after!.amount_cents)).toBe(45_000);
    });
  });

  it("refuses payments of an order whose «paid by hand» mark late money cleared", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const advance = await pay(tx, owner, w.orderB, "100,00", 45_000);
      const label = (
        await rows<{ n: number }>(tx, sql`select number as n from orders where id = ${w.orderB}`)
      )[0]!.n;
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        moveOrder(inner, audit, bank(), owner, {
          orderNumber: `#${String(label).padStart(4, "0")}`,
          draft: {
            from: "job_scheduled",
            to: "paid",
            overrideReason: "Cliente paga o resto na semana que vem",
          },
        }),
      );
      const rest = await pay(tx, owner, w.orderB, "350,00", 35_000);
      expect(rest.late).toMatchObject({ overrideCleared: true });
      expect(await code(reverse(tx, owner, rest.paymentId, 35_000))).toBe("OVERRIDE_ORDER");
      expect(await code(reverse(tx, owner, advance.paymentId, 10_000))).toBe("OVERRIDE_ORDER");
    });
  });

  it("a commission the owner cancelled stays cancelled when the order is paid again, said on the order", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      const pix = bank();
      await finishA(tx, w, pix);
      const ownerCancel = async () => {
        const live = (await commissionsOf(tx, w.orderA)).filter((c) => c.status === "accrued");
        expect(live.map((c) => c.kind)).toEqual(["accrual"]);
        await withAudit(tx, ctxOf(owner), (inner, audit) =>
          cancelPartnerCommission(inner, audit, owner, {
            commissionId: live[0]!.id,
            reason: "Acordo com o parceiro: sem comissão",
          }),
        );
      };
      // Paid, cancelled as a mistake and paid again: the second accrual is the re-accrual.
      const first = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      await reverse(tx, owner, first.paymentId, 45_000);
      const second = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      // Then the owner cancels it, and the payment is typed with the wrong method and fixed.
      await ownerCancel();
      await reverse(tx, owner, second.paymentId, 45_000, "Era Pix, não dinheiro");
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix, "transfer");

      const all = await commissionsOf(tx, w.orderA);
      expect(all.filter((c) => c.status !== "cancelled")).toEqual([]);
      expect(all).toHaveLength(2);
      const [note] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${w.orderA} and diff -> 'after' ->> 'reason' = 'owner_cancelled'`,
      );
      expect(note!.summary_ru).toMatch(/не начислена снова: владелец отменил её \(R\$ 45,00\)/);
    });
  });

  it("a late first accrual after a hand mark takes the terms of the day the money comes, never the cancelled accrual's", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const partnerId = await partnerOf(tx, w.orderA);
      const pix = bank();
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      // Marked paid by hand with nothing received: the cancelled accrual is not reused (no money).
      const label = (
        await rows<{ n: number }>(tx, sql`select number as n from orders where id = ${w.orderA}`)
      )[0]!.n;
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        moveOrder(inner, audit, pix, owner, {
          orderNumber: `#${String(label).padStart(4, "0")}`,
          draft: { from: "job_scheduled", to: "paid", overrideReason: "Cliente paga na semana que vem" },
        }),
      );
      await rows(tx, sql`update partners set commission_bp = 500 where id = ${partnerId}`);

      // The money comes: the first accrual is late, at today's 5 %, not at the cancelled 10 %.
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const live = (await commissionsOf(tx, w.orderA)).filter((c) => c.status !== "cancelled");
      expect(live.map((c) => [c.kind, c.rate_bp, c.amount_cents])).toEqual([["accrual", 500, "2250"]]);
    });
  });

  it("a Pix whose only refund was cancelled goes back to the inbox with that refund", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const stray = await strayPix(tx, 20_000);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        matchUnmatchedPix(inner, audit, bank(), owner, {
          unmatchedId: stray.unmatchedId,
          orderId: w.orderB,
          expectedDueCents: 45_000,
        }),
      );
      const [refund] = await rows<{ id: string }>(
        tx,
        sql`insert into payment_refunds (payment_id, order_id, amount_cents, refunded_at, source, method, order_action, decided_by, decided_at, reason, recorded_by)
            values (${stray.paymentId}, ${w.orderB}, 5000, now(), 'owner', 'pix', 'await_payment', ${owner}, now(), 'Cliente pediu de volta', ${owner})
            returning id`,
      );
      await rows(
        tx,
        sql`update payment_refunds set reversed_at = now(), reversed_by = ${owner}, reversal_reason = 'Devolução digitada por engano' where id = ${refund!.id}`,
      );

      const result = await reverse(tx, owner, stray.paymentId, 20_000, "Pix era do pedido da Ana");
      expect(result.outcome).toBe("unmatched");
      const [moved] = await rows<{ order_id: string | null; reversed: boolean }>(
        tx,
        sql`select order_id, reversed_at is not null as reversed from payment_refunds where id = ${refund!.id}`,
      );
      expect(moved).toEqual({ order_id: null, reversed: true });
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_type = 'payment_refund' and entity_id = ${refund!.id}`,
      );
      expect(entry!.summary_ru).toMatch(/^Отменённый возврат R\$ 50,00 по Pix снят с заказа/);
    });
  });

  it("the database refuses a cancel without its reason and refunds above their payment", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const advance = await pay(tx, owner, w.orderA, "100,00", 45_000);
      const refused = async (query: ReturnType<typeof sql>) => {
        try {
          await tx.transaction(async (sp) => {
            await setRowScope(sp, systemScope);
            await sp.execute(query);
            await sp.execute(sql`set constraints all immediate`);
          });
          return "saved";
        } catch (error) {
          return (
            (error as { cause?: { code?: string }; code?: string }).cause?.code ??
            (error as { code?: string }).code
          );
        }
      };
      expect(
        await refused(sql`update payments set status = 'reversed' where id = ${advance.paymentId}`),
      ).toBe("23514");
      const refund = (cents: number) =>
        sql`insert into payment_refunds (payment_id, order_id, amount_cents, refunded_at, source, method, order_action, decided_by, decided_at, reason, recorded_by)
            values (${advance.paymentId}, ${w.orderA}, ${cents}, now(), 'owner', 'cash', 'await_payment', ${owner}, now(), 'Cliente desistiu', ${owner})`;
      expect(await refused(refund(10_001))).toBe("23514");
      // A refund on no order needs no decision (`none`); one with a decision there is refused.
      const stray = await strayPix(tx, 20_000);
      const strayRefund = (action: string) =>
        sql`insert into payment_refunds (payment_id, amount_cents, refunded_at, source, method, order_action, decided_by, decided_at, reason, recorded_by)
            values (${stray.paymentId}, 15000, now(), 'owner', 'pix', ${action}::refund_order_action, ${owner}, now(), 'Pix enviado por engano', ${owner})`;
      expect(await refused(strayRefund("await_payment"))).toBe("23514");
      // A bank refund on no order must say `none`: undecided, nobody could ever decide it.
      expect(
        await refused(
          sql`insert into payment_refunds (payment_id, amount_cents, refunded_at, source, bank_refund_id)
              values (${stray.paymentId}, 5000, now(), 'bank', 'D-s1a-no-order')`,
        ),
      ).toBe("23514");
      expect(
        await refused(
          sql`insert into payment_refunds (payment_id, amount_cents, refunded_at, source, bank_refund_id, order_action)
              values (${stray.paymentId}, 5000, now(), 'bank', 'D-s1a-no-order', 'none')`,
        ),
      ).toBe("saved");
      expect(await refused(strayRefund("none"))).toBe("saved");
      // A refund within the payment passes; then cancelling the payment is refused.
      expect(await refused(refund(10_000))).toBe("saved");
      expect(await code(reverse(tx, owner, advance.paymentId, 10_000))).toBe("HAS_REFUNDS");
    });
  });
});
