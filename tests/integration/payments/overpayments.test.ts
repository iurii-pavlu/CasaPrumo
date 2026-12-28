import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ManualPaymentDraft } from "@/features/finance/manual-payment";
import { withAudit, type DbExecutor } from "@/server/audit";
import { setRowScope, systemScope } from "@/server/access/rows";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { recordManualPayment } from "@/server/payments/manual";
import { moveOrder } from "@/server/orders/moves";
import { reversePayment } from "@/server/payments/reverse";
import {
  cancelPartnerCommission,
  CommissionError,
  correctPartnerCommission,
  payPartnerCommissions,
  undoPartnerPayout,
} from "@/server/partners/commissions";
import { dropOrderPay, loadPayoutRules, openPayout } from "@/server/payouts/accrual";
import { PayoutError, payInstallerPayout, undoInstallerPayout } from "@/server/payouts/payouts";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run, type World } from "../installer/world";
import { onOrderPaid } from "@/server/payments/order-paid";
import { OverpaymentError, waiveOverpayment, withholdOverpayment } from "@/server/payments/overpayments";
import { decideRefund, recordRefund } from "@/server/payments/refunds";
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
      const books = await booksDiff(tx);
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
      // The books: rows 45 less the owner's 10 against nothing owed plus the 35 still overpaid.
      expect(await booksDiff(tx)).toEqual(books);
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      expect(await partnerRow(tx, w.orderA)).toMatchObject({ status: "closed" });
      expect(await booksDiff(tx)).toEqual(books);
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

describe("the owner's decision on an overpayment (S1c-2)", () => {
  const decideOn = (
    tx: DbExecutor,
    actor: string,
    how: "withhold" | "waive",
    overpaymentId: string,
    expectedAmountCents: number,
    reason = "Combinado com o montador",
  ) =>
    withAudit(tx, ctxOf(actor), (inner, audit) =>
      (how === "withhold" ? withholdOverpayment : waiveOverpayment)(inner, audit, actor, {
        overpaymentId,
        reason,
        expectedAmountCents,
      }),
    );
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
      return "saved";
    } catch (error) {
      if (error instanceof OverpaymentError) return error.code;
      throw error;
    }
  };
  const idsOf = async (tx: DbExecutor, orderId: string) =>
    Object.fromEntries(
      (
        await rows<{ kind: string; id: string }>(
          tx,
          sql`select kind, id from overpayments where order_id = ${orderId} and status <> 'closed'`,
        )
      ).map((r) => [r.kind, r.id]),
    ) as { installer: string; partner: string };
  const payoutCentsOf = (tx: DbExecutor, userId: string) =>
    rows<{ amount_cents: string }>(
      tx,
      sql`select amount_cents from payouts where user_id = ${userId} and status = 'due' order by period_start limit 1`,
    ).then((r) => Number(r[0]?.amount_cents ?? 0));

  it("withheld from the installer's next payout and by a partner correction; given back when the order is paid again", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const ids = await idsOf(tx, w.orderA);

      // A's next payout that is due holds nothing yet, so R$ 180,00 cannot come off it.
      expect(await code(decideOn(tx, owner, "withhold", ids.installer, 18_000))).toBe("PAYOUT_TOO_SMALL");
      // A's pay for another job lands in that payout: R$ 200,00 on order B, where A joins the team.
      const next = await withAudit(tx, ctxOf(owner), async (inner, audit) => {
        await setRowScope(inner, systemScope);
        return openPayout(
          inner,
          audit,
          { id: w.installerA, name: "A" },
          localDate(new Date()),
          await loadPayoutRules(inner, new Date()),
        );
      });
      await rows(
        tx,
        sql`insert into order_installers (order_id, user_id) values (${w.orderB}, ${w.installerA})`,
      );
      await rows(
        tx,
        sql`insert into payout_accruals (payout_id, order_id, user_id, base_cents, rate_bp, amount_cents)
            values (${next.id}, ${w.orderB}, ${w.installerA}, 50000, 4000, 20000)`,
      );
      await rows(tx, sql`update payouts set amount_cents = amount_cents + 20000 where id = ${next.id}`);
      const books = await booksDiff(tx);
      const before = await payoutCentsOf(tx, w.installerA);
      expect(before).toBe(20_000);

      expect(await code(decideOn(tx, owner, "withhold", ids.installer, 17_000))).toBe("STALE");
      expect(await code(decideOn(tx, owner, "withhold", ids.installer, 18_000, "não"))).toBe("INVALID");
      const withheld = await decideOn(tx, owner, "withhold", ids.installer, 18_000);
      expect(withheld).toMatchObject({ status: "withheld", amountCents: 18_000, payoutId: next.id });
      expect(await payoutCentsOf(tx, w.installerA)).toBe(2_000);
      const partner = await decideOn(tx, owner, "withhold", ids.partner, 4_500, "Combinado com o parceiro");
      expect(partner.correctionId).not.toBeNull();
      expect(await code(decideOn(tx, owner, "waive", ids.partner, 4_500))).toBe("NOT_OPEN");
      expect(await booksDiff(tx)).toEqual(books);

      // Paid again in full: nothing is overpaid, so what was withheld comes back.
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        { kind: "installer", status: "closed" },
        { kind: "partner", status: "closed", reason: "заказ оплачен снова: удержанное возвращено" },
      ]);
      const [partnerLines] = await rows<{ total: string }>(
        tx,
        sql`select sum(amount_cents)::text as total from partner_commissions where overpayment_id = ${ids.partner}`,
      );
      expect(partnerLines!.total).toBe("0");
      expect(await payoutCentsOf(tx, w.installerA)).toBe(20_000);
      expect(await booksDiff(tx)).toEqual(books);
    });
  });

  /** A's due payout holding R$ 200,00 of pay for order B, as in the test above. */
  const payForB = async (tx: DbExecutor, w: World, owner: string) => {
    const next = await withAudit(tx, ctxOf(owner), async (inner, audit) => {
      await setRowScope(inner, systemScope);
      return openPayout(
        inner,
        audit,
        { id: w.installerA, name: "A" },
        localDate(new Date()),
        await loadPayoutRules(inner, new Date()),
      );
    });
    await rows(
      tx,
      sql`insert into order_installers (order_id, user_id) values (${w.orderB}, ${w.installerA})`,
    );
    await rows(
      tx,
      sql`insert into payout_accruals (payout_id, order_id, user_id, base_cents, rate_bp, amount_cents)
          values (${next.id}, ${w.orderB}, ${w.installerA}, 50000, 4000, 20000)`,
    );
    await rows(tx, sql`update payouts set amount_cents = amount_cents + 20000 where id = ${next.id}`);
    return next.id;
  };
  /** Every line for one overpayment: payout lines and partner corrections, summed. */
  const linesOf = async (tx: DbExecutor, overpaymentId: string) => {
    const [r] = await rows<{ payout: string; partner: string }>(
      tx,
      sql`select (select coalesce(sum(amount_cents), 0) from payout_adjustments where overpayment_id = ${overpaymentId})::text as payout,
                 (select coalesce(sum(amount_cents), 0) from partner_commissions where overpayment_id = ${overpaymentId})::text as partner`,
    );
    return { payout: Number(r!.payout), partner: Number(r!.partner) };
  };
  const live = (tx: DbExecutor, orderId: string) =>
    rows<{ kind: string; status: string; amount_cents: string }>(
      tx,
      sql`select kind, status, amount_cents from overpayments where order_id = ${orderId} and status <> 'closed' order by kind, status`,
    );

  it("withheld, then paid again on a lower amount: what is no longer owed comes back, the rest stays withheld", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const ids = await idsOf(tx, w.orderA);
      await payForB(tx, w, owner);
      const books = await booksDiff(tx);
      await decideOn(tx, owner, "withhold", ids.installer, 18_000);
      await decideOn(tx, owner, "withhold", ids.partner, 4_500);
      expect(await payoutCentsOf(tx, w.installerA)).toBe(2_000);

      // The owner agreed R$ 400,00; the client pays it: A is owed 160, the partner 40.
      await rows(tx, sql`update orders set final_amount_cents = 40000 where id = ${w.orderA}`);
      await pay(tx, owner, w.orderA, "400,00", 40_000, pix);
      expect(await live(tx, w.orderA)).toEqual([
        { kind: "installer", status: "withheld", amount_cents: "2000" },
        { kind: "partner", status: "withheld", amount_cents: "500" },
      ]);
      // Every line sums to what stays withheld: −180 + 160 on the payout, −45 + 40 for the partner.
      expect(await linesOf(tx, ids.installer)).toEqual({ payout: -2_000, partner: 0 });
      expect(await linesOf(tx, ids.partner)).toEqual({ payout: 0, partner: -500 });
      expect(await payoutCentsOf(tx, w.installerA)).toBe(18_000);
      expect(await booksDiff(tx)).toEqual(books);
    });
  });

  it("waived, then paid again: the waiver goes down to what is still overpaid, or closes", async () => {
    for (const final of [40_000, 45_000])
      await inWorld(async (tx, w) => {
        const owner = await ownerOf(tx);
        const pix = bank();
        const { paid } = await paidOut(tx, w, owner, pix);
        await reverse(tx, owner, paid.paymentId, 45_000);
        const ids = await idsOf(tx, w.orderA);
        const books = await booksDiff(tx);
        await decideOn(tx, owner, "waive", ids.installer, 18_000);
        await decideOn(tx, owner, "waive", ids.partner, 4_500);
        await rows(tx, sql`update orders set final_amount_cents = ${final} where id = ${w.orderA}`);
        await pay(tx, owner, w.orderA, final === 40_000 ? "400,00" : "450,00", final, pix);
        expect(await live(tx, w.orderA)).toEqual(
          final === 40_000
            ? [
                { kind: "installer", status: "waived", amount_cents: "2000" },
                { kind: "partner", status: "waived", amount_cents: "500" },
              ]
            : [],
        );
        // A waiver moves no money; the books hold the partner's rate plus what is still waived.
        expect(await linesOf(tx, ids.partner)).toEqual({ payout: 0, partner: 0 });
        expect(await booksDiff(tx)).toEqual(books);
      });
  });

  it("a payout that loses the pay holding a withholding gives it back; the overpayment is open again", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const ids = await idsOf(tx, w.orderA);
      await payForB(tx, w, owner);
      await decideOn(tx, owner, "withhold", ids.installer, 18_000);
      expect(await payoutCentsOf(tx, w.installerA)).toBe(2_000);
      // Order B stops being paid: its R$ 200,00 leaves the payout, which cannot go below 0.
      const [b] = await rows<{ number: number }>(tx, sql`select number from orders where id = ${w.orderB}`);
      await withAudit(tx, ctxOf(owner), async (inner, audit) => {
        await setRowScope(inner, systemScope);
        return dropOrderPay(inner, audit, { id: w.orderB, number: b!.number }, "teste");
      });
      expect(await payoutCentsOf(tx, w.installerA)).toBe(0);
      expect(await live(tx, w.orderA)).toEqual([
        { kind: "installer", status: "open", amount_cents: "18000" },
        { kind: "partner", status: "open", amount_cents: "4500" },
      ]);
      expect(await linesOf(tx, ids.installer)).toEqual({ payout: 0, partner: 0 });
    });
  });

  it("the owner's reason alone goes on the line; a withholding line cannot be cancelled by itself", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const ids = await idsOf(tx, w.orderA);
      const reason = "x".repeat(300);
      const { correctionId } = await decideOn(tx, owner, "withhold", ids.partner, 4_500, reason);
      const [line] = await rows<{ reason: string }>(
        tx,
        sql`select reason from partner_commissions where id = ${correctionId}`,
      );
      expect(line!.reason).toBe(reason);
      const refused = await withAudit(tx, ctxOf(owner), (inner, audit) =>
        cancelPartnerCommission(inner, audit, owner, {
          commissionId: correctionId!,
          reason: "Desfazer a linha",
        }),
      ).then(
        () => "saved",
        (e) => (e instanceof CommissionError ? e.code : String(e)),
      );
      expect(refused).toBe("OVERPAYMENT_LINE");
    });
  });

  it("a withholding given back goes to the payout that carries it, so a later loss of pay there holds", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const ids = await idsOf(tx, w.orderA);
      // December's payout holds R$ 100,00; January's holds R$ 200,00 of A's pay for order B.
      const december = await withAudit(tx, ctxOf(owner), async (inner, audit) => {
        await setRowScope(inner, systemScope);
        return openPayout(
          inner,
          audit,
          { id: w.installerA, name: "A" },
          localDate(new Date()),
          await loadPayoutRules(inner, new Date()),
        );
      });
      await rows(tx, sql`update payouts set amount_cents = 10000 where id = ${december.id}`);
      const [january] = await rows<{ id: string; period_start: string }>(
        tx,
        sql`insert into payouts (user_id, period_start, period_end, due_on, amount_cents)
            select ${w.installerA}, (period_end + 1), (period_end + 1 + interval '1 month' - interval '1 day')::date,
                   (period_end + 1 + interval '1 month')::date, 20000
              from payouts where id = ${december.id}
            returning id, period_start::text`,
      );
      await rows(
        tx,
        sql`insert into order_installers (order_id, user_id) values (${w.orderB}, ${w.installerA})`,
      );
      await rows(
        tx,
        sql`insert into payout_accruals (payout_id, order_id, user_id, base_cents, rate_bp, amount_cents)
            values (${january!.id}, ${w.orderB}, ${w.installerA}, 50000, 4000, 20000)`,
      );
      const amountOf = async (payoutId: string) =>
        Number(
          (
            await rows<{ a: string }>(
              tx,
              sql`select amount_cents::text as a from payouts where id = ${payoutId}`,
            )
          )[0]!.a,
        );
      const withheld = await decideOn(tx, owner, "withhold", ids.installer, 18_000);
      expect(withheld.payoutId).toBe(january!.id);
      expect(await amountOf(january!.id)).toBe(2_000);

      // A is paid again in full: the 180 goes back to January, which carries it, not to December.
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      expect(await amountOf(december.id)).toBe(10_000);
      expect(await amountOf(january!.id)).toBe(20_000);
      expect(await live(tx, w.orderA)).toEqual([]);
      // Order B then loses its pay: January is emptied, nothing is left withheld there.
      const [b] = await rows<{ number: number }>(tx, sql`select number from orders where id = ${w.orderB}`);
      await withAudit(tx, ctxOf(owner), async (inner, audit) => {
        await setRowScope(inner, systemScope);
        return dropOrderPay(inner, audit, { id: w.orderB, number: b!.number }, "teste");
      });
      expect(await amountOf(january!.id)).toBe(0);
      expect(await linesOf(tx, ids.installer)).toEqual({ payout: 0, partner: 0 });
    });
  });

  it("a correction made while an overpayment is open shows at once; the decision on the old amount is stale", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const a = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, a.paid.paymentId, 45_000);
      const ids = await idsOf(tx, w.orderA);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        correctPartnerCommission(inner, audit, owner, {
          commissionId: a.accrualId,
          amountCents: -1_000,
          reason: "Desconto combinado com o parceiro",
          expectedOrderTotalCents: 4_500,
        }),
      );
      expect(await live(tx, w.orderA)).toContainEqual({
        kind: "partner",
        status: "open",
        amount_cents: "3500",
      });
      expect(await code(decideOn(tx, owner, "withhold", ids.partner, 4_500))).toBe("STALE");
      expect(await decideOn(tx, owner, "withhold", ids.partner, 3_500)).toMatchObject({ amountCents: 3_500 });
      const [total] = await rows<{ t: string }>(
        tx,
        sql`select sum(amount_cents)::text as t from partner_commissions
             where order_id = ${w.orderA} and status <> 'cancelled' and (kind <> 'top_up' or cancelled_by_payment_id is null)`,
      );
      expect(total!.t).toBe("0");
    });
  });

  it("a correction that takes all of it off an order still not paid closes the row, saying so", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const a = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, a.paid.paymentId, 45_000);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        correctPartnerCommission(inner, audit, owner, {
          commissionId: a.accrualId,
          amountCents: -4_500,
          reason: "Parceiro devolveu a comissão",
          expectedOrderTotalCents: 4_500,
        }),
      );
      expect(await overpaymentsOf(tx, w.orderA)).toContainEqual(
        expect.objectContaining({
          kind: "partner",
          status: "closed",
          reason: "выплаченное по заказу уменьшилось: ничего не переплачено",
        }),
      );
    });
  });

  it("waived with a reason; the owner only", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const ids = await idsOf(tx, w.orderA);
      const [manager] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status) values ('Gerente', 'gerente.s1c2@test.example', 'manager', 'active') returning id`,
      );
      expect(await code(decideOn(tx, manager!.id, "waive", ids.installer, 18_000))).toBe("FORBIDDEN");
      expect(await decideOn(tx, owner, "waive", ids.installer, 18_000)).toMatchObject({ status: "waived" });
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        { kind: "installer", status: "waived", reason: "Combinado com o montador" },
        { kind: "partner", status: "open" },
      ]);
    });
  });

  const amountOfPayout = async (tx: DbExecutor, payoutId: string) =>
    Number(
      (
        await rows<{ a: string }>(tx, sql`select amount_cents::text as a from payouts where id = ${payoutId}`)
      )[0]!.a,
    );
  const payOut = (tx: DbExecutor, owner: string, payoutId: string, cents: number) =>
    withAudit(tx, ctxOf(owner), (inner, audit) =>
      payInstallerPayout(inner, audit, owner, {
        payoutId,
        expectedAmountCents: cents,
        method: "pix",
        paidOn: localDate(new Date()),
      }),
    );

  const refundOf = (
    tx: DbExecutor,
    owner: string,
    pix: InterMockAdapter,
    paymentId: string,
    amountCents: number,
    expectedRefundableCents: number,
    orderAction: "await_payment" | "reduce_amount",
  ) =>
    withAudit(tx, ctxOf(owner), (inner, audit) =>
      recordRefund(inner, audit, pix, owner, {
        paymentId,
        amountCents,
        method: "cash",
        refundedOn: localDate(new Date()),
        reason: "Cliente pediu de volta",
        orderAction,
        expectedRefundableCents,
      }),
    );

  it("an order lowered, paid out, then refunded: both overpayments at the lowered figures, closed when paid again", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const partnerId = await partnerOf(tx, w.orderA);
      await payModel(tx, w.installerA);
      await finishA(tx, w, pix);
      const paid = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      // A discount of R$ 50,00: R$ 160,00 for A, R$ 45,00 less R$ 5,00 for the partner.
      await refundOf(tx, owner, pix, paid.paymentId, 5_000, 45_000, "reduce_amount");
      const [payout] = await rows<{ id: string; amount_cents: string }>(
        tx,
        sql`select p.id, p.amount_cents from payouts p join payout_accruals a on a.payout_id = p.id where a.order_id = ${w.orderA}`,
      );
      await payOut(tx, owner, payout!.id, Number(payout!.amount_cents));
      const due = await commissionsOf(tx, w.orderA);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        payPartnerCommissions(inner, audit, owner, {
          partnerId,
          commissionIds: due.map((c) => c.id),
          expectedTotalCents: 4_000,
          method: "pix",
          paidOn: localDate(new Date()),
        }),
      );
      // The rest goes back too and the order waits for its money: what was paid is overpaid.
      await refundOf(tx, owner, pix, paid.paymentId, 40_000, 40_000, "await_payment");
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        { kind: "installer", status: "open", paid_cents: "16000", amount_cents: "16000" },
        { kind: "partner", status: "open", paid_cents: "4000", amount_cents: "4000" },
      ]);
      await pay(tx, owner, w.orderA, "400,00", 40_000, pix);
      expect(await live(tx, w.orderA)).toEqual([]);
    });
  });

  it("lowering a paid order whose payout holds a withholding gives back what the payout can no longer hold", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const ids = await idsOf(tx, w.orderA);
      // A second order for A, paid: R$ 180,00 on A's next payout.
      const c = await w.addJob({ installer: w.installerA });
      await readyToFinish(tx, w.installerA, c.jobId);
      await run(tx, w.installerA, c.jobId, { type: "finish" }, undefined, pix);
      const paidC = await pay(tx, owner, c.orderId, "450,00", 45_000, pix);
      const withheld = await decideOn(tx, owner, "withhold", ids.installer, 18_000);
      expect(await amountOfPayout(tx, withheld.payoutId!)).toBe(0);
      // Half of C goes back as a discount: A's pay for C falls to R$ 90,00, which the payout can't
      // hold beside the 180 withheld, so 90 of it goes back and waits for the owner again.
      await refundOf(tx, owner, pix, paidC.paymentId, 22_500, 45_000, "reduce_amount");
      expect(await amountOfPayout(tx, withheld.payoutId!)).toBe(0);
      expect(await live(tx, w.orderA)).toEqual([
        { kind: "installer", status: "open", amount_cents: "9000" },
        { kind: "installer", status: "withheld", amount_cents: "9000" },
        { kind: "partner", status: "open", amount_cents: "4500" },
      ]);
      expect(await linesOf(tx, ids.installer)).toEqual({ payout: -9_000, partner: 0 });
      // The journal gives the payout as it stood after the give-back (90 → 0), and the give-back
      // says why: the order's amount went down, not that it is no longer paid.
      const [entry] = await rows<{ before: number; after: number }>(
        tx,
        sql`select (diff->'before'->>'payoutCents')::int as before, (diff->'after'->>'payoutCents')::int as after
              from audit_events where entity_type = 'payout_accrual' and action = 'update'
             order by seq desc limit 1`,
      );
      expect(entry).toEqual({ before: 9_000, after: 0 });
      const [line] = await rows<{ reason: string }>(
        tx,
        sql`select reason from payout_adjustments where overpayment_id = ${ids.installer} and amount_cents > 0`,
      );
      expect(line!.reason).toMatch(/^удержание снято: сумма заказа #\d+ уменьшена$/);
    });
  });
  const undo = (tx: DbExecutor, owner: string, payoutId: string) =>
    withAudit(tx, ctxOf(owner), (inner, audit) =>
      undoInstallerPayout(inner, audit, owner, { payoutId, reason: "Pagamento registrado por engano" }),
    );
  const paidPayoutOf = async (tx: DbExecutor, orderId: string) =>
    (
      await rows<{ id: string }>(
        tx,
        sql`select p.id from payouts p join payout_accruals a on a.payout_id = p.id
             where a.order_id = ${orderId} and p.status = 'paid'`,
      )
    )[0]!.id;

  // S1c-3: a payout undone while it holds an unpaid order's shares or a withholding.
  const undoPayouts = async (tx: DbExecutor, owner: string, orderId: string) => {
    const [installer] = await rows<{ id: string }>(
      tx,
      sql`select p.id from payouts p join payout_accruals a on a.payout_id = p.id
           where a.order_id = ${orderId} and p.status = 'paid'`,
    );
    const [partner] = await rows<{ id: string }>(
      tx,
      sql`select distinct ledger_entry_id as id from partner_commissions
           where order_id = ${orderId} and ledger_entry_id is not null`,
    );
    const reason = "Pagamento registrado por engano";
    await withAudit(tx, ctxOf(owner), (inner, audit) =>
      undoInstallerPayout(inner, audit, owner, { payoutId: installer!.id, reason }),
    );
    await withAudit(tx, ctxOf(owner), (inner, audit) =>
      undoPartnerPayout(inner, audit, owner, { ledgerEntryId: partner!.id, reason }),
    );
    return installer!.id;
  };

  it("a payout undone for an order no longer paid: its shares do not come back, the overpayments close", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const books = await booksDiff(tx);
      const [before] = await rows<{ a: string }>(
        tx,
        sql`select p.amount_cents::text as a from payouts p join payout_accruals x on x.payout_id = p.id
             where x.order_id = ${w.orderA}`,
      );
      const payoutId = await undoPayouts(tx, owner, w.orderA);
      // Nothing paid is left, so nothing is overpaid; no pay or commission is payable either.
      expect(await live(tx, w.orderA)).toEqual([]);
      const [left] = await rows<{ pay: string; commission: string }>(
        tx,
        sql`select (select amount_cents::text from payouts where id = ${payoutId}) as pay,
                   (select coalesce(sum(amount_cents), 0)::text from partner_commissions
                     where order_id = ${w.orderA} and status <> 'cancelled') as commission`,
      );
      // The payout is due again without A's R$ 180,00 for this order.
      expect(left).toEqual({ pay: String(Number(before!.a) - 18_000), commission: "0" });
      expect(await booksDiff(tx)).toEqual(books);
      // Paid again: both shares accrue afresh, once.
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const [again] = await rows<{ n: string }>(
        tx,
        sql`select count(*)::text as n from payout_accruals where order_id = ${w.orderA} and amount_cents = 18000`,
      );
      expect(again!.n).toBe("1");
      expect(await commissionsOf(tx, w.orderA)).toContainEqual(
        expect.objectContaining({ kind: "accrual", status: "accrued", amount_cents: "4500" }),
      );
      expect(await live(tx, w.orderA)).toEqual([]);
    });
  });

  it("a payout undone with a withholding on it keeps the withholding while the payout holds it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const ids = await idsOf(tx, w.orderA);
      const next = await payForB(tx, w, owner);
      await rows(tx, sql`update orders set status = 'paid', paid_at = now() where id = ${w.orderB}`);
      await decideOn(tx, owner, "withhold", ids.installer, 18_000);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        payInstallerPayout(inner, audit, owner, {
          payoutId: next,
          expectedAmountCents: 2_000,
          method: "pix",
          paidOn: localDate(new Date()),
        }),
      );
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        undoInstallerPayout(inner, audit, owner, {
          payoutId: next,
          reason: "Pagamento registrado por engano",
        }),
      );
      // Due again with B's pay and the line: the 180 stays withheld there.
      expect(await payoutCentsOf(tx, w.installerA)).toBe(2_000);
      expect(await live(tx, w.orderA)).toContainEqual({
        kind: "installer",
        status: "withheld",
        amount_cents: "18000",
      });
      expect(await linesOf(tx, ids.installer)).toEqual({ payout: -18_000, partner: 0 });
    });
  });

  for (const before of ["open", "withheld"] as const)
    it(`a paid order on a lower amount: its payout undone, the R$ 20,00 still ${before}, then withheld from it`, async () => {
      await inWorld(async (tx, w) => {
        const owner = await ownerOf(tx);
        const pix = bank();
        const { paid } = await paidOut(tx, w, owner, pix);
        await reverse(tx, owner, paid.paymentId, 45_000);
        const payout = await paidPayoutOf(tx, w.orderA);
        if (before === "withheld") await payForB(tx, w, owner);
        await rows(tx, sql`update orders set final_amount_cents = 40000 where id = ${w.orderA}`);
        await pay(tx, owner, w.orderA, "400,00", 40_000, pix);
        const ids = await idsOf(tx, w.orderA);
        if (before === "withheld") await decideOn(tx, owner, "withhold", ids.installer, 2_000);
        const undone = await amountOfPayout(tx, payout);
        await undo(tx, owner, payout);
        // The order is paid: its R$ 180,00 is payable again, and what is overpaid stays as it was.
        expect(await amountOfPayout(tx, payout)).toBe(undone);
        expect(await live(tx, w.orderA)).toContainEqual({
          kind: "installer",
          status: before,
          amount_cents: "2000",
        });
        if (before === "open") {
          const withheld = await decideOn(tx, owner, "withhold", ids.installer, 2_000);
          expect(withheld.payoutId).toBe(payout);
          expect(await amountOfPayout(tx, payout)).toBe(undone - 2_000);
        }
        expect(await linesOf(tx, ids.installer)).toEqual({ payout: -2_000, partner: 0 });
      });
    });

  for (const febState of ["due", "paid", "short"] as const)
    it(`a payout undone after its withholding was given back elsewhere: ${
      {
        due: "the line moves, a later refund holds",
        paid: "refused, the give-back is paid out",
        short: "refused, the give-back's payout holds too little",
      }[febState]
    }`, async () => {
      await inWorld(async (tx, w) => {
        const owner = await ownerOf(tx);
        const pix = bank();
        const { paid } = await paidOut(tx, w, owner, pix);
        await reverse(tx, owner, paid.paymentId, 45_000);
        const ids = await idsOf(tx, w.orderA);
        const january = await payForB(tx, w, owner);
        await rows(tx, sql`update orders set status = 'paid', paid_at = now() where id = ${w.orderB}`);
        await decideOn(tx, owner, "withhold", ids.installer, 18_000);
        await payOut(tx, owner, january, 2_000);
        // A is paid again: January is paid out, so the 180 goes back on the next payout.
        await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
        const [february] = await rows<{ id: string; amount_cents: string }>(
          tx,
          sql`select p.id, p.amount_cents from payouts p
               where p.user_id = ${w.installerA} and p.status = 'due'
                 and exists (select 1 from payout_adjustments j where j.payout_id = p.id and j.overpayment_id = ${ids.installer})`,
        );
        expect(Number(february!.amount_cents)).toBe(18_000);
        if (febState !== "due") {
          if (febState === "paid") await payOut(tx, owner, february!.id, 18_000);
          // February lost pay meanwhile (set by hand here): it can no longer take the −180 back.
          else await rows(tx, sql`update payouts set amount_cents = 10000 where id = ${february!.id}`);
          const refused = await undo(tx, owner, january).then(
            () => "saved",
            (e) => (e instanceof PayoutError ? e.code : String(e)),
          );
          expect(refused).toBe(febState === "paid" ? "GIVEN_BACK_PAID" : "GIVEN_BACK_SHORT");
          return;
        }
        await undo(tx, owner, january);
        // The −180 and its +180 now stand on January; February is back to nothing.
        expect(await amountOfPayout(tx, january)).toBe(20_000);
        expect(await amountOfPayout(tx, february!.id)).toBe(0);
        // B loses its pay: January is emptied, never below 0.
        const [b] = await rows<{ number: number }>(tx, sql`select number from orders where id = ${w.orderB}`);
        await withAudit(tx, ctxOf(owner), async (inner, audit) => {
          await setRowScope(inner, systemScope);
          return dropOrderPay(inner, audit, { id: w.orderB, number: b!.number }, "teste");
        });
        expect(await amountOfPayout(tx, january)).toBe(0);
        expect(await linesOf(tx, ids.installer)).toEqual({ payout: 0, partner: 0 });
      });
    });
  for (const state of ["open", "withheld", "waived"] as const)
    it(`a discount on a paid order whose payout was undone keeps the R$ 20,00 ${state}: the accrual is the new target plus it`, async () => {
      await inWorld(async (tx, w) => {
        const owner = await ownerOf(tx);
        const pix = bank();
        const { paid } = await paidOut(tx, w, owner, pix);
        await reverse(tx, owner, paid.paymentId, 45_000);
        const payout = await paidPayoutOf(tx, w.orderA);
        if (state === "withheld") await payForB(tx, w, owner);
        await rows(tx, sql`update orders set final_amount_cents = 40000 where id = ${w.orderA}`);
        const again = await pay(tx, owner, w.orderA, "400,00", 40_000, pix);
        const ids = await idsOf(tx, w.orderA);
        if (state === "withheld") await decideOn(tx, owner, "withhold", ids.installer, 2_000);
        if (state === "waived") await decideOn(tx, owner, "waive", ids.installer, 2_000);
        // Both payouts undone (the order is paid, so its shares stay payable): the discount is allowed.
        await undoPayouts(tx, owner, w.orderA);
        const books = await booksDiff(tx);
        const before = await amountOfPayout(tx, payout);
        // R$ 50,00 off: A's target is 40 % of R$ 350,00 = R$ 140,00, and R$ 20,00 is still overpaid.
        await refundOf(tx, owner, pix, again.paymentId, 5_000, 40_000, "reduce_amount");
        const [accrual] = await rows<{ amount_cents: string }>(
          tx,
          sql`select amount_cents from payout_accruals where order_id = ${w.orderA} and user_id = ${w.installerA}`,
        );
        expect(accrual!.amount_cents).toBe("16000");
        expect(await amountOfPayout(tx, payout)).toBe(before - 2_000);
        expect(await live(tx, w.orderA)).toEqual([
          { kind: "installer", status: state, amount_cents: "2000" },
          { kind: "partner", status: "open", amount_cents: "500" },
        ]);
        expect(await linesOf(tx, ids.installer)).toEqual({
          payout: state === "withheld" ? -2_000 : 0,
          partner: 0,
        });
        await rows(
          tx,
          sql`update payment_refunds set created_at = created_at + interval '1 second' where order_id = ${w.orderA}`,
        );
        expect(await booksDiff(tx)).toEqual(books);
      });
    });
  // S1c-4: a discount or a close of an order whose shares are paid out.
  it("a discount on a paid order with both shares paid out: they stay paid, the part no longer owed is overpaid", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      const payout = await paidPayoutOf(tx, w.orderA);
      const before = await amountOfPayout(tx, payout);
      const books = await booksDiff(tx);
      const back = await refundOf(tx, owner, pix, paid.paymentId, 5_000, 45_000, "reduce_amount");
      expect(await orderStatusOf(tx, w.orderA)).toBe("paid");
      // A was paid R$ 180,00 and is owed 40 % of R$ 400,00; the partner R$ 45,00 for R$ 40,00.
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        {
          kind: "installer",
          status: "open",
          paid_cents: "18000",
          amount_cents: "2000",
          refund_id: back.refundId,
        },
        {
          kind: "partner",
          status: "open",
          paid_cents: "4500",
          amount_cents: "500",
          refund_id: back.refundId,
        },
      ]);
      // Nothing paid out is rewritten, and no correction is written for the partner.
      expect(await amountOfPayout(tx, payout)).toBe(before);
      expect((await commissionsOf(tx, w.orderA)).map((c) => c.kind)).toEqual(["accrual"]);
      await rows(
        tx,
        sql`update payment_refunds set created_at = created_at + interval '1 second' where id = ${back.refundId}`,
      );
      expect(await booksDiff(tx)).toEqual(books);
    });
  });

  it("a discount on an order shared by two installers: A paid out is overpaid by it, B still due keeps its older R$ 10,00 and its cause, the partner gets a correction", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      await partnerOf(tx, w.orderA);
      await payModel(tx, w.installerA);
      await payModel(tx, w.installerB);
      await rows(tx, sql`update order_installers set share_bp = 5000 where order_id = ${w.orderA}`);
      await rows(
        tx,
        sql`insert into order_installers (order_id, user_id, share_bp) values (${w.orderA}, ${w.installerB}, 5000)`,
      );
      await finishA(tx, w, pix);
      const first = await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const payoutOf = async (userId: string) =>
        (
          await rows<{ id: string; amount_cents: string }>(
            tx,
            sql`select p.id, p.amount_cents from payouts p join payout_accruals a on a.payout_id = p.id
                 where a.order_id = ${w.orderA} and a.user_id = ${userId}`,
          )
        )[0]!;
      // 40 % of half of R$ 450,00 each: R$ 90,00, both paid out; the partner's R$ 45,00 is not.
      const payoutA = await payoutOf(w.installerA);
      const payoutB = await payoutOf(w.installerB);
      await payOut(tx, owner, payoutA.id, Number(payoutA.amount_cents));
      await payOut(tx, owner, payoutB.id, Number(payoutB.amount_cents));
      // Cancelled as a mistake and paid again on R$ 400,00: each is owed R$ 80,00, R$ 10,00 overpaid.
      await reverse(tx, owner, first.paymentId, 45_000);
      await rows(tx, sql`update orders set final_amount_cents = 40000 where id = ${w.orderA}`);
      const again = await pay(tx, owner, w.orderA, "400,00", 40_000, pix);
      // B's payout undone: due again with its R$ 90,00, the R$ 10,00 still open.
      await undo(tx, owner, payoutB.id);
      const older = (await overpaymentsOf(tx, w.orderA)).filter((r) => r.kind === "installer");
      expect(older.map((r) => r.amount_cents)).toEqual(["1000", "1000"]);
      const books = await booksDiff(tx);
      const dueB = await amountOfPayout(tx, payoutB.id);

      // R$ 50,00 off (R$ 350,00): each is owed R$ 70,00.
      const back = await refundOf(tx, owner, pix, again.paymentId, 5_000, 40_000, "reduce_amount");
      const byUser = await rows<{
        user_id: string;
        amount_cents: string;
        refund_id: string | null;
        payment_id: string;
      }>(
        tx,
        sql`select user_id, amount_cents, refund_id, payment_id from overpayments
             where order_id = ${w.orderA} and kind = 'installer' and status = 'open'`,
      );
      const rowOf = (userId: string) => byUser.find((r) => r.user_id === userId)!;
      // A, paid out: R$ 90,00 paid, R$ 70,00 owed, overpaid by this discount.
      expect(rowOf(w.installerA)).toMatchObject({ amount_cents: "2000", refund_id: back.refundId });
      // B, due: its accrual is R$ 70,00 plus the R$ 10,00 still overpaid; the row keeps its cause.
      const olderB = older.find((r) => r.payment_id === rowOf(w.installerB).payment_id)!;
      expect(rowOf(w.installerB)).toMatchObject({
        amount_cents: "1000",
        refund_id: olderB.refund_id,
        payment_id: first.paymentId,
      });
      const [accrualB] = await rows<{ amount_cents: string }>(
        tx,
        sql`select amount_cents from payout_accruals where order_id = ${w.orderA} and user_id = ${w.installerB}`,
      );
      expect(accrualB!.amount_cents).toBe("8000");
      expect(await amountOfPayout(tx, payoutB.id)).toBe(dueB - 1_000);
      // The partner's accrual was never paid: one automatic correction of −R$ 5,00 for the refund.
      const partner = await commissionsOf(tx, w.orderA);
      expect(partner.filter((c) => c.status !== "cancelled").map((c) => [c.kind, c.amount_cents])).toEqual([
        ["accrual", "4000"],
        ["correction", "-500"],
      ]);
      expect((await overpaymentsOf(tx, w.orderA)).filter((r) => r.kind === "partner")).toEqual([]);
      await rows(
        tx,
        sql`update payment_refunds set created_at = created_at + interval '1 second' where id = ${back.refundId}`,
      );
      expect(await booksDiff(tx)).toEqual(books);
    });
  });

  it("a second discount names only the overpayments it raises; one it leaves as it was keeps the first refund", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      const first = await refundOf(tx, owner, pix, paid.paymentId, 5_000, 45_000, "reduce_amount");
      // R$ 0,01 more: 40 % of R$ 399,99 and 10 % of it round to the same shares, so nothing is raised.
      await refundOf(tx, owner, pix, paid.paymentId, 1, 40_000, "reduce_amount");
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        { kind: "installer", status: "open", amount_cents: "2000", refund_id: first.refundId },
        { kind: "partner", status: "open", amount_cents: "500", refund_id: first.refundId },
      ]);
      // R$ 49,99 more (R$ 350,00): both are raised by it, so it names them.
      const third = await refundOf(tx, owner, pix, paid.paymentId, 4_999, 39_999, "reduce_amount");
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        { kind: "installer", status: "open", amount_cents: "4000", refund_id: third.refundId },
        { kind: "partner", status: "open", amount_cents: "1000", refund_id: third.refundId },
      ]);
    });
  });

  it("a discount that leaves an older overpayment as it was writes no journal line on it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await refundOf(tx, owner, pix, paid.paymentId, 5_000, 45_000, "reduce_amount");
      const before = await rows<{ n: string }>(
        tx,
        sql`select count(*)::text as n from audit_events where entity_type = 'overpayment'`,
      );
      await refundOf(tx, owner, pix, paid.paymentId, 1, 40_000, "reduce_amount");
      const after = await rows<{ n: string }>(
        tx,
        sql`select count(*)::text as n from audit_events where entity_type = 'overpayment'`,
      );
      expect(after[0]!.n).toBe(before[0]!.n);
    });
  });

  it("a second discount after the first R$ 20,00 was withheld opens only the new part; the withholding stays", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      const first = await refundOf(tx, owner, pix, paid.paymentId, 5_000, 45_000, "reduce_amount");
      await payForB(tx, w, owner);
      const ids = await idsOf(tx, w.orderA);
      await decideOn(tx, owner, "withhold", ids.installer, 2_000);
      const due = await payoutCentsOf(tx, w.installerA);
      // R$ 50,00 more (R$ 350,00): A is owed R$ 140,00 of R$ 180,00 paid, R$ 20,00 of it withheld.
      const second = await refundOf(tx, owner, pix, paid.paymentId, 5_000, 40_000, "reduce_amount");
      const after = (await overpaymentsOf(tx, w.orderA)).sort((x, y) =>
        `${x.kind}${x.status}`.localeCompare(`${y.kind}${y.status}`),
      );
      expect(after).toMatchObject([
        { kind: "installer", status: "open", amount_cents: "2000", refund_id: second.refundId },
        { kind: "installer", status: "withheld", amount_cents: "2000", refund_id: first.refundId },
        { kind: "partner", status: "open", amount_cents: "1000", refund_id: second.refundId },
      ]);
      expect(await linesOf(tx, ids.installer)).toEqual({ payout: -2_000, partner: 0 });
      expect(await payoutCentsOf(tx, w.installerA)).toEqual(due);
    });
  });

  it("a paid order with both shares paid out, given back in full and closed: all of both is overpaid", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      const books = await booksDiff(tx);
      const back = await withAudit(tx, ctxOf(owner), (inner, audit) =>
        recordRefund(inner, audit, pix, owner, {
          paymentId: paid.paymentId,
          amountCents: 45_000,
          method: "cash",
          refundedOn: localDate(new Date()),
          reason: "Cliente desistiu",
          orderAction: "close_order",
          lostReason: "too_expensive",
          expectedRefundableCents: 45_000,
        }),
      );
      expect(back.orderStatus).toBe("lost");
      expect(await overpaymentsOf(tx, w.orderA)).toMatchObject([
        { kind: "installer", status: "open", amount_cents: "18000", refund_id: back.refundId },
        { kind: "partner", status: "open", amount_cents: "4500", refund_id: back.refundId },
      ]);
      // One transaction gives every row the same time; in real use the refund comes later.
      await rows(
        tx,
        sql`update payment_refunds set created_at = created_at + interval '1 second' where id = ${back.refundId}`,
      );
      expect(await booksDiff(tx)).toEqual(books);
    });
  });

  it("a later decision lowers a waiting order with paid-out shares: paid again on the lower amount, the rest overpaid", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      // R$ 50,00 back, the order waits for it: both shares are overpaid in full while it waits.
      const back = await refundOf(tx, owner, pix, paid.paymentId, 5_000, 45_000, "await_payment");
      expect(await live(tx, w.orderA)).toEqual([
        { kind: "installer", status: "open", amount_cents: "18000" },
        { kind: "partner", status: "open", amount_cents: "4500" },
      ]);
      // The owner then lowers it by that refund: R$ 400,00 held of R$ 400,00, the order is paid.
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        decideRefund(inner, audit, pix, owner, {
          refundId: back.refundId,
          orderAction: "reduce_amount",
          reason: "Desconto combinado com o cliente",
          expectedOrderAction: "await_payment",
        }),
      );
      expect(await orderStatusOf(tx, w.orderA)).toBe("paid");
      expect(await live(tx, w.orderA)).toEqual([
        { kind: "installer", status: "open", amount_cents: "2000" },
        { kind: "partner", status: "open", amount_cents: "500" },
      ]);
    });
  });
  const undo = (tx: DbExecutor, owner: string, payoutId: string) =>
    withAudit(tx, ctxOf(owner), (inner, audit) =>
      undoInstallerPayout(inner, audit, owner, { payoutId, reason: "Pagamento registrado por engano" }),
    );
  const paidPayoutOf = async (tx: DbExecutor, orderId: string) =>
    (
      await rows<{ id: string }>(
        tx,
        sql`select p.id from payouts p join payout_accruals a on a.payout_id = p.id
             where a.order_id = ${orderId} and p.status = 'paid'`,
      )
    )[0]!.id;

  // S1c-3: a payout undone while it holds an unpaid order's shares or a withholding.
  const undoPayouts = async (tx: DbExecutor, owner: string, orderId: string) => {
    const [installer] = await rows<{ id: string }>(
      tx,
      sql`select p.id from payouts p join payout_accruals a on a.payout_id = p.id
           where a.order_id = ${orderId} and p.status = 'paid'`,
    );
    const [partner] = await rows<{ id: string }>(
      tx,
      sql`select distinct ledger_entry_id as id from partner_commissions
           where order_id = ${orderId} and ledger_entry_id is not null`,
    );
    const reason = "Pagamento registrado por engano";
    await withAudit(tx, ctxOf(owner), (inner, audit) =>
      undoInstallerPayout(inner, audit, owner, { payoutId: installer!.id, reason }),
    );
    await withAudit(tx, ctxOf(owner), (inner, audit) =>
      undoPartnerPayout(inner, audit, owner, { ledgerEntryId: partner!.id, reason }),
    );
    return installer!.id;
  };

  it("a payout undone for an order no longer paid: its shares do not come back, the overpayments close", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const books = await booksDiff(tx);
      const [before] = await rows<{ a: string }>(
        tx,
        sql`select p.amount_cents::text as a from payouts p join payout_accruals x on x.payout_id = p.id
             where x.order_id = ${w.orderA}`,
      );
      const payoutId = await undoPayouts(tx, owner, w.orderA);
      // Nothing paid is left, so nothing is overpaid; no pay or commission is payable either.
      expect(await live(tx, w.orderA)).toEqual([]);
      const [left] = await rows<{ pay: string; commission: string }>(
        tx,
        sql`select (select amount_cents::text from payouts where id = ${payoutId}) as pay,
                   (select coalesce(sum(amount_cents), 0)::text from partner_commissions
                     where order_id = ${w.orderA} and status <> 'cancelled') as commission`,
      );
      // The payout is due again without A's R$ 180,00 for this order.
      expect(left).toEqual({ pay: String(Number(before!.a) - 18_000), commission: "0" });
      expect(await booksDiff(tx)).toEqual(books);
      // Paid again: both shares accrue afresh, once.
      await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
      const [again] = await rows<{ n: string }>(
        tx,
        sql`select count(*)::text as n from payout_accruals where order_id = ${w.orderA} and amount_cents = 18000`,
      );
      expect(again!.n).toBe("1");
      expect(await commissionsOf(tx, w.orderA)).toContainEqual(
        expect.objectContaining({ kind: "accrual", status: "accrued", amount_cents: "4500" }),
      );
      expect(await live(tx, w.orderA)).toEqual([]);
    });
  });

  it("a payout undone with a withholding on it keeps the withholding while the payout holds it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const { paid } = await paidOut(tx, w, owner, pix);
      await reverse(tx, owner, paid.paymentId, 45_000);
      const ids = await idsOf(tx, w.orderA);
      const next = await payForB(tx, w, owner);
      await rows(tx, sql`update orders set status = 'paid', paid_at = now() where id = ${w.orderB}`);
      await decideOn(tx, owner, "withhold", ids.installer, 18_000);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        payInstallerPayout(inner, audit, owner, {
          payoutId: next,
          expectedAmountCents: 2_000,
          method: "pix",
          paidOn: localDate(new Date()),
        }),
      );
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        undoInstallerPayout(inner, audit, owner, {
          payoutId: next,
          reason: "Pagamento registrado por engano",
        }),
      );
      // Due again with B's pay and the line: the 180 stays withheld there.
      expect(await payoutCentsOf(tx, w.installerA)).toBe(2_000);
      expect(await live(tx, w.orderA)).toContainEqual({
        kind: "installer",
        status: "withheld",
        amount_cents: "18000",
      });
      expect(await linesOf(tx, ids.installer)).toEqual({ payout: -18_000, partner: 0 });
    });
  });

  for (const before of ["open", "withheld"] as const)
    it(`a paid order on a lower amount: its payout undone, the R$ 20,00 still ${before}, then withheld from it`, async () => {
      await inWorld(async (tx, w) => {
        const owner = await ownerOf(tx);
        const pix = bank();
        const { paid } = await paidOut(tx, w, owner, pix);
        await reverse(tx, owner, paid.paymentId, 45_000);
        const payout = await paidPayoutOf(tx, w.orderA);
        if (before === "withheld") await payForB(tx, w, owner);
        await rows(tx, sql`update orders set final_amount_cents = 40000 where id = ${w.orderA}`);
        await pay(tx, owner, w.orderA, "400,00", 40_000, pix);
        const ids = await idsOf(tx, w.orderA);
        if (before === "withheld") await decideOn(tx, owner, "withhold", ids.installer, 2_000);
        const undone = await amountOfPayout(tx, payout);
        await undo(tx, owner, payout);
        // The order is paid: its R$ 180,00 is payable again, and what is overpaid stays as it was.
        expect(await amountOfPayout(tx, payout)).toBe(undone);
        expect(await live(tx, w.orderA)).toContainEqual({
          kind: "installer",
          status: before,
          amount_cents: "2000",
        });
        if (before === "open") {
          const withheld = await decideOn(tx, owner, "withhold", ids.installer, 2_000);
          expect(withheld.payoutId).toBe(payout);
          expect(await amountOfPayout(tx, payout)).toBe(undone - 2_000);
        }
        expect(await linesOf(tx, ids.installer)).toEqual({ payout: -2_000, partner: 0 });
      });
    });

  for (const febState of ["due", "paid", "short"] as const)
    it(`a payout undone after its withholding was given back elsewhere: ${
      {
        due: "the line moves, a later refund holds",
        paid: "refused, the give-back is paid out",
        short: "refused, the give-back's payout holds too little",
      }[febState]
    }`, async () => {
      await inWorld(async (tx, w) => {
        const owner = await ownerOf(tx);
        const pix = bank();
        const { paid } = await paidOut(tx, w, owner, pix);
        await reverse(tx, owner, paid.paymentId, 45_000);
        const ids = await idsOf(tx, w.orderA);
        const january = await payForB(tx, w, owner);
        await rows(tx, sql`update orders set status = 'paid', paid_at = now() where id = ${w.orderB}`);
        await decideOn(tx, owner, "withhold", ids.installer, 18_000);
        await payOut(tx, owner, january, 2_000);
        // A is paid again: January is paid out, so the 180 goes back on the next payout.
        await pay(tx, owner, w.orderA, "450,00", 45_000, pix);
        const [february] = await rows<{ id: string; amount_cents: string }>(
          tx,
          sql`select p.id, p.amount_cents from payouts p
               where p.user_id = ${w.installerA} and p.status = 'due'
                 and exists (select 1 from payout_adjustments j where j.payout_id = p.id and j.overpayment_id = ${ids.installer})`,
        );
        expect(Number(february!.amount_cents)).toBe(18_000);
        if (febState !== "due") {
          if (febState === "paid") await payOut(tx, owner, february!.id, 18_000);
          // February lost pay meanwhile (set by hand here): it can no longer take the −180 back.
          else await rows(tx, sql`update payouts set amount_cents = 10000 where id = ${february!.id}`);
          const refused = await undo(tx, owner, january).then(
            () => "saved",
            (e) => (e instanceof PayoutError ? e.code : String(e)),
          );
          expect(refused).toBe(febState === "paid" ? "GIVEN_BACK_PAID" : "GIVEN_BACK_SHORT");
          return;
        }
        await undo(tx, owner, january);
        // The −180 and its +180 now stand on January; February is back to nothing.
        expect(await amountOfPayout(tx, january)).toBe(20_000);
        expect(await amountOfPayout(tx, february!.id)).toBe(0);
        // B loses its pay: January is emptied, never below 0.
        const [b] = await rows<{ number: number }>(tx, sql`select number from orders where id = ${w.orderB}`);
        await withAudit(tx, ctxOf(owner), async (inner, audit) => {
          await setRowScope(inner, systemScope);
          return dropOrderPay(inner, audit, { id: w.orderB, number: b!.number }, "teste");
        });
        expect(await amountOfPayout(tx, january)).toBe(0);
        expect(await linesOf(tx, ids.installer)).toEqual({ payout: 0, partner: 0 });
      });
    });
  for (const state of ["open", "withheld", "waived"] as const)
    it(`a discount on a paid order whose payout was undone keeps the R$ 20,00 ${state}: the accrual is the new target plus it`, async () => {
      await inWorld(async (tx, w) => {
        const owner = await ownerOf(tx);
        const pix = bank();
        const { paid } = await paidOut(tx, w, owner, pix);
        await reverse(tx, owner, paid.paymentId, 45_000);
        const payout = await paidPayoutOf(tx, w.orderA);
        if (state === "withheld") await payForB(tx, w, owner);
        await rows(tx, sql`update orders set final_amount_cents = 40000 where id = ${w.orderA}`);
        const again = await pay(tx, owner, w.orderA, "400,00", 40_000, pix);
        const ids = await idsOf(tx, w.orderA);
        if (state === "withheld") await decideOn(tx, owner, "withhold", ids.installer, 2_000);
        if (state === "waived") await decideOn(tx, owner, "waive", ids.installer, 2_000);
        // Both payouts undone (the order is paid, so its shares stay payable): the discount is allowed.
        await undoPayouts(tx, owner, w.orderA);
        const books = await booksDiff(tx);
        const before = await amountOfPayout(tx, payout);
        // R$ 50,00 off: A's target is 40 % of R$ 350,00 = R$ 140,00, and R$ 20,00 is still overpaid.
        await refundOf(tx, owner, pix, again.paymentId, 5_000, 40_000, "reduce_amount");
        const [accrual] = await rows<{ amount_cents: string }>(
          tx,
          sql`select amount_cents from payout_accruals where order_id = ${w.orderA} and user_id = ${w.installerA}`,
        );
        expect(accrual!.amount_cents).toBe("16000");
        expect(await amountOfPayout(tx, payout)).toBe(before - 2_000);
        expect(await live(tx, w.orderA)).toEqual([
          { kind: "installer", status: state, amount_cents: "2000" },
          { kind: "partner", status: "open", amount_cents: "500" },
        ]);
        expect(await linesOf(tx, ids.installer)).toEqual({
          payout: state === "withheld" ? -2_000 : 0,
          partner: 0,
        });
        await rows(
          tx,
          sql`update payment_refunds set created_at = created_at + interval '1 second' where order_id = ${w.orderA}`,
        );
        expect(await booksDiff(tx)).toEqual(books);
      });
    });
});
