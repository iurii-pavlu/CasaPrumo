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
) =>
  withAudit(tx, ctxOf(actor), (inner, audit) =>
    reversePayment(inner, audit, actor, { paymentId, reason, expectedAmountCents }),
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
        /больше не оплачен, но уже выплачено по нему: .* R\$ 180,00\. Переплата ждёт решения владельца$/,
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
      // A refund within the payment passes; then cancelling the payment is refused.
      expect(await refused(refund(10_000))).toBe("saved");
      expect(await code(reverse(tx, owner, advance.paymentId, 10_000))).toBe("HAS_REFUNDS");
    });
  });
});
