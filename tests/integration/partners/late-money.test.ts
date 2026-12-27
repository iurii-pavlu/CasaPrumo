import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ManualPaymentDraft } from "@/features/finance/manual-payment";
import { systemContext, withAudit, type DbExecutor } from "@/server/audit";
import { setRowScope, systemScope } from "@/server/access/rows";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import type { ReceivedPix } from "@/server/payments/types";
import { moveOrder } from "@/server/orders/moves";
import { bookPix } from "@/server/payments/booking";
import { ManualPaymentError, recordManualPayment } from "@/server/payments/manual";
import { matchUnmatchedPix, PixMatchError } from "@/server/payments/match";
import {
  cancelPartnerCommission,
  CommissionError,
  payPartnerCommissions,
  topUpPartnerCommission,
} from "@/server/partners/commissions";
import { loadOrdersData } from "@/server/repositories/db/orders";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, readyToFinish, run, type World } from "../installer/world";

// B-42e on a real PostgreSQL, as the app role with row-level security: an order
// the owner marked paid by hand with money missing takes the rest, by hand or
// from the Pix inbox. It stays paid (no second `onOrderPaid`: installer pay and
// the margin do not move), each later payment tops the partner's commission up
// at the accrual's rate and partner, and the mark is cleared, journalled with
// who set it and why, once the money is complete. Refused: a payment once paid
// in full, an overpayment, a stale figure. A cancelled accrual is never topped
// up, a cancelled top-up never comes back, and an order that had no accrual at
// the mark gets none later (the owner's open decision).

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

const manualCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof ManualPaymentError) return error.code;
    if (error instanceof PixMatchError) return error.code;
    if (error instanceof CommissionError) return error.code;
    throw error;
  }
};

/** A partner with `bp` since 01/01/2026 who brought the client of `orderId`. */
async function partnerOf(
  tx: DbExecutor,
  orderId: string,
  patch: { status?: string; bp?: number; since?: string | null; name?: string } = {},
) {
  const [partner] = await rows<{ id: string }>(
    tx,
    sql`insert into partners (name, type, status, commission_bp, b2b_prices, contract_since)
        values (${patch.name ?? "Estúdio Teste"}, 'designer', ${patch.status ?? "active"}::partner_status,
                ${patch.bp ?? 1000}, true, ${patch.since === undefined ? "2026-01-01" : patch.since})
        returning id`,
  );
  await rows(
    tx,
    sql`update clients set partner_id = ${partner!.id} where id = (select client_id from orders where id = ${orderId})`,
  );
  return partner!.id;
}

const pay = (tx: DbExecutor, owner: string, orderId: string, amount: string, expectedDueCents: number) =>
  withAudit(tx, ctxOf(owner), (inner, audit) =>
    recordManualPayment(inner, audit, bank(), owner, {
      orderId,
      draft: { method: "cash", amount, date: localDate(new Date()), note: "" } satisfies ManualPaymentDraft,
      expectedDueCents,
    }),
  );

let seq = 0;
/** A Pix to the key, booked as the webhook would: it lands in the inbox. */
async function strayPix(tx: DbExecutor, amountCents: number) {
  seq += 1;
  const pix: ReceivedPix = {
    e2eId: `E00000000202612220400LATE${String(seq).padStart(7, "0")}`,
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
  return { pix, paymentId: outcome.paymentId, unmatchedId: inbox!.id };
}

const matchPix = (
  tx: DbExecutor,
  owner: string,
  unmatchedId: string,
  orderId: string,
  expectedDueCents: number,
) =>
  withAudit(tx, ctxOf(owner), (inner, audit) =>
    matchUnmatchedPix(inner, audit, bank(), owner, { unmatchedId, orderId, expectedDueCents }),
  );

/**
 * Job A finished (a QR for R$ 450,00), `receivedCents` recorded by transfer,
 * then the owner marks order A paid by hand.
 */
async function markedPaid(tx: DbExecutor, w: World, owner: string, receivedCents = 20_000) {
  const pix = bank();
  await readyToFinish(tx, w.installerA, w.jobA);
  await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
  if (receivedCents > 0)
    await withAudit(tx, ctxOf(owner), (inner, audit) =>
      recordManualPayment(inner, audit, pix, owner, {
        orderId: w.orderA,
        draft: {
          method: "transfer",
          amount: (receivedCents / 100).toFixed(2).replace(".", ","),
          date: localDate(new Date()),
          note: "",
        },
        expectedDueCents: 45_000,
      }),
    );
  const [order] = await rows<{ number: number }>(tx, sql`select number from orders where id = ${w.orderA}`);
  const label = `#${String(order!.number).padStart(4, "0")}`;
  const moved = await withAudit(tx, ctxOf(owner), (inner, audit) =>
    moveOrder(inner, audit, pix, owner, {
      orderNumber: label,
      draft: { from: "job_scheduled", to: "paid", overrideReason: "Cliente paga o resto na semana que vem" },
    }),
  );
  expect(moved).toMatchObject({ overridden: true });
  return { label, moved };
}

const commissionsOf = (tx: DbExecutor, orderId: string) =>
  rows<{
    id: string;
    kind: string;
    partner_id: string;
    payment_id: string | null;
    base_cents: string;
    rate_bp: number;
    amount_cents: string;
    status: string;
  }>(
    tx,
    sql`select id, kind, partner_id, payment_id, base_cents, rate_bp, amount_cents, status
        from partner_commissions where order_id = ${orderId} order by created_at, kind`,
  );

const orderOf = async (tx: DbExecutor, orderId: string) =>
  (
    await rows<{
      status: string;
      paid_at: Date;
      paid_override_by: string | null;
      paid_override_reason: string | null;
    }>(
      tx,
      sql`select status, paid_at, paid_override_by, paid_override_reason from orders where id = ${orderId}`,
    )
  )[0]!;

/** Installer pay and the margin snapshot of the order: they must not move after the mark. */
const settledOf = async (tx: DbExecutor, orderId: string) =>
  (
    await rows<{ pay: string; margins: string; margin: string | null }>(
      tx,
      sql`select (select coalesce(sum(amount_cents), 0) from payout_accruals where order_id = ${orderId})::text as pay,
                 (select count(*) from order_margins where order_id = ${orderId})::text as margins,
                 (select margin_cents::text from order_margins where order_id = ${orderId}) as margin`,
    )
  )[0]!;

const journalLine = async (tx: DbExecutor, entityId: string, pattern: string) =>
  (
    await rows<{ summary_ru: string }>(
      tx,
      sql`select summary_ru from audit_events where entity_id = ${entityId} and summary_ru like ${pattern} order by seq`,
    )
  ).map((r) => r.summary_ru);

describe("money after a hand-marked paid order (B-42e)", () => {
  it("takes the rest in two parts, by hand and from the inbox: a top-up per payment, the mark cleared at the end, pay and margin unchanged", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const partner = await partnerOf(tx, w.orderA);
      const { label, moved } = await markedPaid(tx, w, owner);
      expect(moved.paid?.commission).toMatchObject({ accrued: true, amountCents: 2_000 });
      const marked = await orderOf(tx, w.orderA);
      const settled = await settledOf(tx, w.orderA);

      // The page offers «Оплата получена» for the rest.
      const page = await asOwner(tx, () => loadOrdersData(tx, { payments: true }));
      const state = Object.values(page.payments).find((p) => p.orderId === w.orderA);
      expect(state).toMatchObject({ stage: "late", confirmedCents: 20_000, dueCents: 25_000 });

      // R$ 150,00 by hand.
      const first = await pay(tx, owner, w.orderA, "150", 25_000);
      expect(first).toMatchObject({ orderStatus: "paid", dueCents: 10_000, paid: null });
      expect(first.late).toMatchObject({
        overrideCleared: false,
        topUp: { toppedUp: true, amountCents: 1_500, orderTotalCents: 3_500 },
      });
      expect(await orderOf(tx, w.orderA)).toEqual(marked);

      // R$ 100,00 Pix from the inbox completes it.
      const stray = await strayPix(tx, 10_000);
      const second = await matchPix(tx, owner, stray.unmatchedId, w.orderA, 10_000);
      expect(second).toMatchObject({ orderStatus: "paid", dueCents: 0, paid: null });
      expect(second.late).toMatchObject({
        overrideCleared: true,
        topUp: { toppedUp: true, amountCents: 1_000, orderTotalCents: 4_500 },
      });

      const list = await commissionsOf(tx, w.orderA);
      expect(list.map((c) => [c.kind, Number(c.amount_cents), Number(c.base_cents), c.partner_id])).toEqual([
        ["accrual", 2_000, 20_000, partner],
        ["top_up", 1_500, 15_000, partner],
        ["top_up", 1_000, 10_000, partner],
      ]);
      expect(list[1]!.payment_id).toBe(first.paymentId);
      expect(list[2]!.payment_id).toBe(stray.paymentId);

      const after = await orderOf(tx, w.orderA);
      expect(after).toMatchObject({ status: "paid", paid_override_by: null, paid_override_reason: null });
      expect(after.paid_at).toEqual(marked.paid_at);
      expect(await settledOf(tx, w.orderA)).toEqual(settled);

      expect(await journalLine(tx, list[1]!.id, "Доначислена комиссия%")).toEqual([
        `Доначислена комиссия партнёру «Estúdio Teste» за заказ ${label}: R$ 15,00 (10% от доплаты R$ 150,00), итого по заказу R$ 35,00`,
      ]);
      const [cleared] = await journalLine(tx, w.orderA, "%оплачен полностью%");
      expect(cleared).toMatch(
        /R\$ 450,00 из R\$ 450,00; отметка «оплачено вручную» \(.+, причина: Cliente paga o resto na semana que vem\) снята$/,
      );
      expect(await journalLine(tx, first.paymentId, "Доплата по заказу%")).toHaveLength(1);

      // Paid in full: the page no longer offers it, and a further payment is refused.
      const full = await asOwner(tx, () => loadOrdersData(tx, { payments: true }));
      expect(Object.values(full.payments).some((p) => p.orderId === w.orderA)).toBe(false);
      expect(await manualCode(pay(tx, owner, w.orderA, "1", 0))).toBe("NOT_PAYABLE");
      const more = await strayPix(tx, 100);
      expect(await manualCode(matchPix(tx, owner, more.unmatchedId, w.orderA, 0))).toBe("NOT_PAYABLE");
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("refuses an overpayment, a stale figure and a replay; the same payment never tops up twice", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      await markedPaid(tx, w, owner);

      // More than still due: by hand the form refuses it, from the inbox TOO_MUCH.
      expect(await manualCode(pay(tx, owner, w.orderA, "250,01", 25_000))).toBe("INVALID");
      const big = await strayPix(tx, 25_001);
      expect(await manualCode(matchPix(tx, owner, big.unmatchedId, w.orderA, 25_000))).toBe("TOO_MUCH");
      // A figure the screen did not show.
      expect(await manualCode(pay(tx, owner, w.orderA, "100", 45_000))).toBe("STALE");

      const first = await pay(tx, owner, w.orderA, "100", 25_000);
      // The same tap again: the figure changed, nothing is written.
      expect(await manualCode(pay(tx, owner, w.orderA, "100", 25_000))).toBe("STALE");
      expect((await commissionsOf(tx, w.orderA)).filter((c) => c.kind === "top_up")).toHaveLength(1);

      // The top-up itself run again for the same payment adds nothing.
      const [order] = await rows<{ number: number }>(
        tx,
        sql`select number from orders where id = ${w.orderA}`,
      );
      const recorded: unknown[] = [];
      const again = await asOwner(tx, async () => {
        await setRowScope(tx, systemScope);
        return topUpPartnerCommission(
          tx,
          { record: (event) => recorded.push(event) },
          { id: w.orderA, number: order!.number, finalAmountCents: 45_000 },
          { id: first.paymentId, amountCents: 10_000 },
          30_000,
        );
      });
      expect(again).toEqual({ toppedUp: false, reason: "already_covered" });
      expect(recorded).toEqual([]);

      // And the database refuses a second top-up for the payment, and a top-up with none.
      const [accrual] = (await commissionsOf(tx, w.orderA)).filter((c) => c.kind === "accrual");
      await tx.execute(sql`savepoint dup`);
      await expect(
        rows(
          tx,
          sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, kind, payment_id)
              values (${accrual!.partner_id}, ${w.orderA}, 1, 1000, 1, 'top_up', ${first.paymentId})`,
        ),
      ).rejects.toThrow();
      await tx.execute(sql`rollback to savepoint dup`);
      await expect(
        rows(
          tx,
          sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, kind)
              values (${accrual!.partner_id}, ${w.orderA}, 1, 1000, 1, 'top_up')`,
        ),
      ).rejects.toThrow();
      await tx.execute(sql`rollback to savepoint dup`);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("tops up the accrual's partner after the client moved, and after the accrual was paid", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const first = await partnerOf(tx, w.orderA);
      await markedPaid(tx, w, owner);
      const [accrual] = await commissionsOf(tx, w.orderA);
      await withAudit(tx, ctxOf(owner), (inner, audit) =>
        payPartnerCommissions(inner, audit, owner, {
          partnerId: first,
          commissionIds: [accrual!.id],
          expectedTotalCents: 2_000,
          method: "pix",
          paidOn: localDate(new Date()),
        }),
      );
      // The client now belongs to another partner with another rate.
      await partnerOf(tx, w.orderA, { name: "Outro Estúdio", bp: 2000 });

      await pay(tx, owner, w.orderA, "250", 25_000);
      const list = await commissionsOf(tx, w.orderA);
      expect(list.map((c) => [c.kind, c.status, c.partner_id, c.rate_bp, Number(c.amount_cents)])).toEqual([
        ["accrual", "paid", first, 1000, 2_000],
        ["top_up", "accrued", first, 1000, 2_500],
      ]);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("never tops up a cancelled accrual; an accrual is not cancelled while a top-up counts; a cancelled top-up is not made again", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      await markedPaid(tx, w, owner);
      const cancel = (commissionId: string) =>
        withAudit(tx, ctxOf(owner), (inner, audit) =>
          cancelPartnerCommission(inner, audit, owner, { commissionId, reason: "Acordo com o parceiro" }),
        );

      await pay(tx, owner, w.orderA, "100", 25_000);
      const [accrual, topUp] = await commissionsOf(tx, w.orderA);
      expect(topUp).toMatchObject({ kind: "top_up", status: "accrued" });
      expect(await manualCode(cancel(accrual!.id))).toBe("INVALID");

      // The owner cancels the top-up: the next payment tops up only its own share.
      await cancel(topUp!.id);
      expect(await journalLine(tx, topUp!.id, "Доначисление комиссии%отменена%")).toHaveLength(1);
      await pay(tx, owner, w.orderA, "50", 15_000);
      const afterCancel = await commissionsOf(tx, w.orderA);
      expect(afterCancel.map((c) => [c.kind, c.status, Number(c.amount_cents)])).toEqual([
        ["accrual", "accrued", 2_000],
        ["top_up", "cancelled", 1_000],
        ["top_up", "accrued", 500],
      ]);

      // With the live top-up cancelled too, the accrual can be cancelled; later money brings nothing back.
      await cancel(afterCancel[2]!.id);
      await cancel(accrual!.id);
      const last = await pay(tx, owner, w.orderA, "100", 10_000);
      expect(last.late).toMatchObject({
        topUp: { toppedUp: false, reason: "accrual_cancelled" },
        overrideCleared: true,
      });
      expect((await commissionsOf(tx, w.orderA)).every((c) => c.status === "cancelled")).toBe(true);
      expect(
        await journalLine(tx, w.orderA, "%не доначислена: комиссия по заказу отменена владельцем"),
      ).toHaveLength(1);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("a partner paused at the mark and active when the money comes gets the commission then; still paused, none (B-47 review)", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const partner = await partnerOf(tx, w.orderA, { status: "paused" });
      const { moved, label } = await markedPaid(tx, w, owner);
      expect(moved.paid?.commission).toMatchObject({ accrued: false, reason: "not_active" });
      // Still paused when R$ 100,00 comes: nothing, and the reason of that day is journalled.
      const paused = await pay(tx, owner, w.orderA, "100", 25_000);
      expect(paused.late).toMatchObject({ topUp: { toppedUp: false, reason: "no_accrual" } });
      expect(await commissionsOf(tx, w.orderA)).toEqual([]);
      expect(await journalLine(tx, w.orderA, "%не начислена на день поступления денег%")).toEqual([
        `Доплата R$ 100,00 по заказу ${label}, комиссия партнёру «Estúdio Teste» не начислена на день поступления денег: партнёр на паузе`,
      ]);
      // Active again when the rest comes: 10 % of all received, R$ 450,00.
      await rows(tx, sql`update partners set status = 'active' where id = ${partner}`);
      const rest = await pay(tx, owner, w.orderA, "150", 15_000);
      expect(rest.late).toMatchObject({
        topUp: { toppedUp: true, amountCents: 4_500, lateAccrual: true },
        overrideCleared: true,
      });
      expect(await commissionsOf(tx, w.orderA)).toEqual([
        expect.objectContaining({
          kind: "accrual",
          partner_id: partner,
          base_cents: "45000",
          amount_cents: "4500",
        }),
      ]);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("an order marked paid with nothing received gets its first commission when money comes, on that day's partner and terms (owner's decision)", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const first = await partnerOf(tx, w.orderA, { bp: 1000, name: "Estúdio Um" });
      const { moved, label } = await markedPaid(tx, w, owner, 0);
      expect(moved.paid?.commission).toMatchObject({ accrued: false, reason: "not_received" });
      // Before the money comes, the client moves to another partner at 20 %, and that partner is paused.
      const second = await partnerOf(tx, w.orderA, { bp: 2000, name: "Estúdio Dois", status: "paused" });
      expect(second).not.toBe(first);

      // R$ 100,00 arrives while the partner is paused: nothing, and the reason of that day is journalled.
      const paused = await pay(tx, owner, w.orderA, "100", 45_000);
      expect(paused.late).toMatchObject({ topUp: { toppedUp: false, reason: "no_accrual" } });
      expect(await commissionsOf(tx, w.orderA)).toEqual([]);
      expect(await journalLine(tx, w.orderA, "%не начислена на день поступления денег%")).toEqual([
        `Доплата R$ 100,00 по заказу ${label}, комиссия партнёру «Estúdio Dois» не начислена на день поступления денег: партнёр на паузе`,
      ]);

      // Active again: the next R$ 50,00 brings the first commission, 20 % of all received (R$ 150,00).
      await rows(tx, sql`update partners set status = 'active' where id = ${second}`);
      const accrued = await pay(tx, owner, w.orderA, "50", 35_000);
      expect(accrued.late).toMatchObject({
        topUp: { toppedUp: true, amountCents: 3_000, lateAccrual: true },
      });
      const [accrual] = await commissionsOf(tx, w.orderA);
      expect(accrual).toMatchObject({
        kind: "accrual",
        partner_id: second,
        payment_id: null,
        base_cents: "15000",
        rate_bp: 2000,
        amount_cents: "3000",
        status: "accrued",
      });
      const [line] = await journalLine(tx, accrual!.id, "%после доплаты%");
      expect(line).toBe(
        `Комиссия партнёру «Estúdio Dois» за заказ ${label} (после доплаты R$ 50,00, условия на день поступления денег): R$ 30,00 (20% от полученных R$ 150,00 из R$ 450,00)`,
      );

      // Later money tops it up at the accrual's rate, even if the rate changes meanwhile.
      await rows(tx, sql`update partners set commission_bp = 500 where id = ${second}`);
      const rest = await pay(tx, owner, w.orderA, "300", 30_000);
      expect(rest.late).toMatchObject({
        topUp: { toppedUp: true, amountCents: 6_000 },
        overrideCleared: true,
      });
      expect((await commissionsOf(tx, w.orderA)).map((c) => [c.kind, c.amount_cents])).toEqual([
        ["accrual", "3000"],
        ["top_up", "6000"],
      ]);
      expect(await journalLine(tx, w.orderA, "%ждёт решения владельца%")).toEqual([]);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("a bank refund of a late Pix after its top-up leaves the top-up as it is", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA);
      await markedPaid(tx, w, owner);
      const stray = await strayPix(tx, 10_000);
      await matchPix(tx, owner, stray.unmatchedId, w.orderA, 25_000);
      const before = await commissionsOf(tx, w.orderA);
      expect(before.map((c) => [c.kind, Number(c.amount_cents), c.status])).toEqual([
        ["accrual", 2_000, "accrued"],
        ["top_up", 1_000, "accrued"],
      ]);
      // The bank reports a refund of that Pix (the webhook or the reconcile sees it again).
      const refunded = {
        ...stray.pix,
        refunds: [{ id: "D1LATE0001", amountCents: 10_000, status: "DEVOLVIDO" }],
      };
      expect(
        await bookPix(tx, systemContext("webhook"), refunded, { provider: "mock", source: "webhook" }),
      ).toMatchObject({ refundsReported: 1 });
      const journal = await rows<{ n: string }>(
        tx,
        sql`select count(*)::text as n from audit_events where action = 'refund_reported' and entity_id = ${stray.paymentId}`,
      );
      expect(journal[0]!.n).toBe("1");
      // Booked as money that went back (S1d); the commission follows the owner's decision, not the bank.
      const refunds = await rows<{ source: string }>(
        tx,
        sql`select source from payment_refunds where payment_id = ${stray.paymentId}`,
      );
      expect(refunds).toEqual([{ source: "bank" }]);
      expect(await commissionsOf(tx, w.orderA)).toEqual(before);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("an order without a partner takes the rest silently; rounding never drifts across top-ups", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await markedPaid(tx, w, owner);
      const late = await pay(tx, owner, w.orderA, "250", 25_000);
      expect(late.late).toMatchObject({
        topUp: { toppedUp: false, reason: "no_partner" },
        overrideCleared: true,
      });
      await tx.execute(sql`set constraints all immediate`);
    });
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await partnerOf(tx, w.orderA, { bp: 750 });
      // 7,5 % of R$ 133,33 = 9,99975 → R$ 10,00; each part is topped up to the share of the running total.
      await markedPaid(tx, w, owner, 13_333);
      await pay(tx, owner, w.orderA, "100", 31_667);
      await pay(tx, owner, w.orderA, "216,67", 21_667);
      const list = await commissionsOf(tx, w.orderA);
      expect(list.map((c) => Number(c.amount_cents))).toEqual([1_000, 750, 1_625]);
      // 7,5 % of R$ 450,00 = R$ 33,75: the sum equals one rounding of the whole.
      expect(list.reduce((s, c) => s + Number(c.amount_cents), 0)).toBe(3_375);
      await tx.execute(sql`set constraints all immediate`);
    });
  });
});
