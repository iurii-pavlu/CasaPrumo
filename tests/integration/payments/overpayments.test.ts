import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ManualPaymentDraft } from "@/features/finance/manual-payment";
import { withAudit, type DbExecutor } from "@/server/audit";
import { setRowScope, systemScope } from "@/server/access/rows";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { recordManualPayment } from "@/server/payments/manual";
import { moveOrder } from "@/server/orders/moves";
import { reversePayment } from "@/server/payments/reverse";
import { correctPartnerCommission, payPartnerCommissions } from "@/server/partners/commissions";
import { payInstallerPayout } from "@/server/payouts/payouts";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run, type World } from "../installer/world";
import { onOrderPaid } from "@/server/payments/order-paid";
import { recordRefund } from "@/server/payments/refunds";
import { checkBooks } from "@/server/finance/books-check";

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

// S1c-1 on a real PostgreSQL, as the app role with row-level security: pay and commission
// already paid out for an order that stops being paid become overpayments (one row per share,
// open, for the owner to decide), and when the order is paid again each owes its target again:
// closed once nothing is overpaid, lowered otherwise.
const overpaymentsOf = (tx: DbExecutor, orderId: string) =>
  rows<{
    kind: string;
    paid_cents: string;
    amount_cents: string;
    status: string;
    refund_id: string | null;
    payment_id: string;
    reason: string | null;
  }>(
    tx,
    sql`select kind, paid_cents, amount_cents, status, refund_id, payment_id, reason from overpayments
         where order_id = ${orderId} order by kind`,
  );
const booksDiff = async (tx: DbExecutor) => (await checkBooks(tx)).byKind;

/** A paid order A whose installer payout and partner commission are both paid out. */
async function paidOut(tx: DbExecutor, w: World, owner: string, pix: InterMockAdapter) {
  const partnerId = await partnerOf(tx, w.orderA);
  await payModel(tx, w.installerA);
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
  return { paid, partnerId, accrualId: accrual!.id };
}

describe("overpayments: shares paid out for an order no longer paid (S1c-1)", () => {
  it("a cancelled payment leaves both shares overpaid; the order paid again closes them", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      const books = await booksDiff(tx);

      const result = await reverse(tx, owner, paid.paymentId, 45_000);
      expect(result.unpaid!.overpayments).toMatchObject([
        { kind: "installer", paidCents: 18_000, amountCents: 18_000, status: "open" },
        { kind: "partner", paidCents: 4_500, amountCents: 4_500, status: "open" },
      ]);
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        {
          kind: "installer",
          amount_cents: "18000",
          status: "open",
          payment_id: paid.paymentId,
          refund_id: null,
        },
        {
          kind: "partner",
          amount_cents: "4500",
          status: "open",
          payment_id: paid.paymentId,
          refund_id: null,
        },
      ]);
      // The partner's paid commission on an unpaid order is the owner's to settle now, not a difference.
      expect(await booksDiff(tx)).toEqual(books);

      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        {
          kind: "installer",
          amount_cents: "18000",
          status: "closed",
          reason: "заказ оплачен снова: ничего не переплачено",
        },
        { kind: "partner", amount_cents: "4500", status: "closed" },
      ]);
      expect(await booksDiff(tx)).toEqual(books);
    });
  });

  it("money given back names its refund; a lower amount paid again leaves the rest open", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      const back = await withAudit(tx, ctxOf(owner), (inner, audit) =>
        recordRefund(inner, audit, pix, owner, {
          paymentId: paid.paymentId,
          amountCents: 5_000,
          method: "cash",
          refundedOn: localDate(new Date()),
          reason: "Cliente pediu de volta",
          orderAction: "await_payment",
          expectedRefundableCents: 45_000,
        }),
      );
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        { kind: "installer", amount_cents: "18000", refund_id: back.refundId },
        { kind: "partner", amount_cents: "4500", refund_id: back.refundId },
      ]);
      // The order paid again on a lower amount, as a later «уменьшить сумму» does (S1b-2c): it holds
      // R$ 400,00 of R$ 400,00, and the paying step runs.
      await rows(
        tx,
        sql`update orders set final_amount_cents = 40000, status = 'paid', paid_at = now() where id = ${w.orderA}`,
      );
      await withAudit(tx, ctxOf(owner), async (inner, audit) => {
        await setRowScope(inner, systemScope);
        return onOrderPaid(inner, audit, w.orderA, new Date());
      });
      expect(await orderStatusOf(tx, w.orderA)).toBe("paid");
      // 40 % and 10 % of R$ 400,00 are owed: R$ 20,00 and R$ 5,00 stay overpaid.
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        { kind: "installer", paid_cents: "18000", amount_cents: "2000", status: "open" },
        { kind: "partner", paid_cents: "4500", amount_cents: "500", status: "open" },
      ]);
    });
  });

  it("a kept correction counts as paid; nothing paid out writes no overpayment", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid, accrualId } = await paidOut(tx, w, owner, pix);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        correctPartnerCommission(inner, audit, owner, {
          commissionId: accrualId,
          amountCents: -1_000,
          reason: "Desconto combinado com o parceiro",
          expectedOrderTotalCents: 4_500,
        }),
      );
      await reverse(tx, owner, paid.paymentId, 45_000);
      expect((await overpaymentsOf(tx, w.orderA)).find((o) => o.kind === "partner")).toMatchObject({
        paid_cents: "3500",
        amount_cents: "3500",
      });

      // Order B: nothing paid out, so a cancelled payment leaves no overpayment.
      const adv = await pay(tx, owner, w.orderB, "450,00", 45_000);
      await reverse(tx, owner, adv.paymentId, 45_000);
      expect(await overpaymentsOf(tx, w.orderB)).toEqual([]);
    });
  });

  const markPaid = async (
    tx: DbExecutor,
    owner: string,
    orderId: string,
    from: string,
    pix: InterMockAdapter,
  ) => {
    const label = (
      await rows<{ n: number }>(tx, sql`select number as n from orders where id = ${orderId}`)
    )[0]!.n;
    await withAudit(tx, ctxOf(owner), (inner, audit) =>
      moveOrder(inner, audit, pix, owner, {
        orderNumber: `#${String(label).padStart(4, "0")}`,
        draft: {
          from: from as "job_scheduled",
          to: "paid",
          overrideReason: "Cliente paga na semana que vem",
        },
      }),
    );
  };
  const partnerRow = async (tx: DbExecutor, orderId: string) =>
    (await overpaymentsOf(tx, orderId)).find((o) => o.kind === "partner" && o.status !== "closed") ??
    (await overpaymentsOf(tx, orderId)).find((o) => o.kind === "partner");

  it("money that comes after a hand mark recomputes the overpayment and closes it once the order holds its money", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      // Marked paid by hand with nothing received: the partner is owed 10 % of nothing yet.
      await markPaid(tx, owner, w.orderA, "job_scheduled", pix);
      expect(await partnerRow(tx, w.orderA)).toMatchObject({ status: "open", amount_cents: "4500" });
      // The R$ 450,00 come in after the mark.
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      expect(await partnerRow(tx, w.orderA)).toMatchObject({ status: "closed" });
    });
  });

  it("a hand mark on R$ 200,00 lowers the partner's overpayment to R$ 25,00; the rest of the money closes it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      await pay(tx, owner, w.orderA, "200,00", 45_000, pix);
      await markPaid(tx, owner, w.orderA, "job_scheduled", pix);
      expect(await partnerRow(tx, w.orderA)).toMatchObject({ status: "open", amount_cents: "2500" });
      await pay(tx, owner, w.orderA, "250,00", 25_000, pix);
      expect(await partnerRow(tx, w.orderA)).toMatchObject({ status: "closed" });
    });
  });

  it("a deduction kept, the order marked paid by hand with nothing received: nothing is owed, R$ 35,00 stays open; the money closes it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const a = await paidOut(tx, w, owner, pix);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        correctPartnerCommission(inner, audit, owner, {
          commissionId: a.accrualId,
          amountCents: -1_000,
          reason: "Desconto combinado com o parceiro",
          expectedOrderTotalCents: 4_500,
        }),
      );
      await reverse(tx, owner, a.paid.paymentId, 45_000);
      // 10 % of nothing less the owner's R$ 10,00 is not a debt: owed is 0, the row stays 35/35.
      await markPaid(tx, owner, w.orderA, "job_scheduled", pix);
      expect(await orderStatusOf(tx, w.orderA)).toBe("paid");
      expect(await partnerRow(tx, w.orderA)).toMatchObject({
        status: "open",
        paid_cents: "3500",
        amount_cents: "3500",
      });
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      expect(await partnerRow(tx, w.orderA)).toMatchObject({ status: "closed" });
    });
  });

  it("the owner's corrections stay his: a bonus is owed again, a deduction kept lowers what is owed", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const correct = (accrualId: string, amountCents: number, expectedOrderTotalCents: number) =>
        withAudit(tx, ctxOf(owner), (inner, audit) =>
          correctPartnerCommission(inner, audit, owner, {
            commissionId: accrualId,
            amountCents,
            reason: "Combinado com o parceiro",
            expectedOrderTotalCents,
          }),
        );
      // A: a bonus of R$ 10,00, the payment typed wrong is cancelled and entered again right.
      const a = await paidOut(tx, w, owner, pix);
      await correct(a.accrualId, 1_000, 4_500);
      await reverse(tx, owner, a.paid.paymentId, 45_000);
      expect(await partnerRow(tx, w.orderA)).toMatchObject({ paid_cents: "5500", amount_cents: "5500" });
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      expect(await partnerRow(tx, w.orderA)).toMatchObject({ status: "closed" });
    });
  });

  it("a deduction of R$ 10,00 kept, the order paid again on R$ 400,00: R$ 5,00 overpaid; on R$ 450,00 nothing", async () => {
    for (const final of [40_000, 45_000])
      await inWorld(async (tx, w) => {
        const owner = await ownerOf(tx);
        const pix = bank();
        const a = await paidOut(tx, w, owner, pix);
        await withAudit(tx, ctxOf(owner), (inner, audit) =>
          correctPartnerCommission(inner, audit, owner, {
            commissionId: a.accrualId,
            amountCents: -1_000,
            reason: "Desconto combinado com o parceiro",
            expectedOrderTotalCents: 4_500,
          }),
        );
        await reverse(tx, owner, a.paid.paymentId, 45_000);
        expect(await partnerRow(tx, w.orderA)).toMatchObject({ paid_cents: "3500", amount_cents: "3500" });
        // The owner agreed a new amount while the order waited; the client pays it.
        await rows(tx, sql`update orders set final_amount_cents = ${final} where id = ${w.orderA}`);
        await pay(tx, owner, w.orderA, final === 40_000 ? "400,00" : "450,00", final, pix);
        expect(await orderStatusOf(tx, w.orderA)).toBe("paid");
        // Owed: 10 % of the money, at most the amount, less the owner's R$ 10,00.
        expect(await partnerRow(tx, w.orderA)).toMatchObject(
          final === 40_000 ? { status: "open", amount_cents: "500" } : { status: "closed" },
        );
      });
  });

  it("an installer reads only his own overpayments; the database refuses an empty or a half-decided row", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const seen = async (role: string, userId: string) =>
        tx.transaction(async (sp) => {
          await setRowScope(sp, { role: role as "installer", personId: userId });
          return (
            await sp.execute<{ kind: string }>(
              sql`select kind from overpayments where order_id = ${w.orderA}`,
            )
          ).rows;
        });
      expect(await seen("installer", w.installerA)).toEqual([{ kind: "installer" }]);
      expect(await seen("installer", w.installerB)).toEqual([]);
      const refused = async (query: ReturnType<typeof sql>) =>
        tx
          .transaction(async (sp) => {
            await setRowScope(sp, systemScope);
            await sp.execute(query);
          })
          .then(
            () => "saved",
            (e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code ?? "error",
          );
      expect(await refused(sql`update overpayments set amount_cents = 0 where order_id = ${w.orderA}`)).toBe(
        "23514",
      );
      expect(await refused(sql`update overpayments set status = 'waived' where order_id = ${w.orderA}`)).toBe(
        "23514",
      );
      expect(await refused(sql`delete from overpayments where order_id = ${w.orderA}`)).toBe("42501");
    });
  });
});
