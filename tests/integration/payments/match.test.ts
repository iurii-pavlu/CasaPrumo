import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { systemContext, withAudit, type DbExecutor } from "@/server/audit";
import { rowScopeOf } from "@/server/access/rows";
import { createMemoryPixStore, InterMockAdapter, PixError } from "@/server/payments";
import { bookPix } from "@/server/payments/booking";
import { matchUnmatchedPix, PixMatchError, type PixMatchRequest } from "@/server/payments/match";
import type { PixProvider, ReceivedPix } from "@/server/payments/types";
import { dbRepositories } from "@/server/repositories/db";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run, type World } from "../installer/world";

// B-25c on a real PostgreSQL, as the app role with row-level security: the owner
// matches a Pix from the unmatched inbox to an order. The same payment and the
// same income row get the order (no second income, the ledger total stays), the
// inbox row is resolved, the order moves by its confirmed payments (an advance
// keeps it scheduled), an active QR is withdrawn at the bank first, and a paid
// order accrues the installer's pay. A refused match writes nothing; a late
// webhook or reconcile of the same Pix books nothing.

function bank() {
  return new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
}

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

const payModel = (tx: DbExecutor, userId: string) =>
  asOwner(tx, () =>
    tx.execute(
      sql`insert into pay_models (user_id, type, params, effective_from)
          values (${userId}, 'pct_of_job'::pay_model_type, ${JSON.stringify({ share_bp: 4000 })}::jsonb, ${localDate(new Date())})`,
    ),
  );

let seq = 0;
/** A Pix sent straight to the key, booked as the webhook would: it lands in the inbox. */
async function strayPix(tx: DbExecutor, amountCents: number) {
  seq += 1;
  const pix: ReceivedPix = {
    e2eId: `E00000000202612201900MATCH${String(seq).padStart(6, "0")}`,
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
  const [inbox] = await rows<{ id: string; entry: string }>(
    tx,
    sql`select u.id, l.id as entry from unmatched_payments u join ledger_entries l on l.payment_id = u.payment_id
        where u.payment_id = ${outcome.paymentId}`,
  );
  return { pix, paymentId: outcome.paymentId, unmatchedId: inbox.id, ledgerEntryId: inbox.entry };
}

const match = (
  tx: DbExecutor,
  actorId: string,
  request: PixMatchRequest,
  provider: PixProvider = bank(),
  role: "owner" | "installer" = "owner",
) =>
  withAudit(tx, { actorType: "user", actorId, actorRole: role, channel: "web" }, (inner, audit) =>
    matchUnmatchedPix(inner, audit, provider, actorId, request),
  );

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "matched";
  } catch (error) {
    if (error instanceof PixMatchError) return error.code;
    throw error;
  }
};

/** B finishes: the order waits for R$ 450,00 with an active QR at `pix`. */
async function finishB(tx: DbExecutor, w: World, pix: PixProvider) {
  await readyToFinish(tx, w.installerB, w.jobB);
  await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
  const [qr] = await rows<{ txid: string }>(
    tx,
    sql`select txid from pix_charges where order_id = ${w.orderB} and status = 'active'`,
  );
  return qr.txid;
}

const snapshot = (tx: DbExecutor) =>
  rows<{ payments: string; income: string; entries: string; audit: string; open: string; active: string }>(
    tx,
    sql`select (select count(*) from payments) as payments,
               (select coalesce(sum(amount_cents), 0) from ledger_entries where type = 'income' and deleted_at is null) as income,
               (select count(*) from ledger_entries) as entries,
               (select count(*) from audit_events) as audit,
               (select count(*) from unmatched_payments where resolved_at is null) as open,
               (select count(*) from pix_charges where status = 'active') as active`,
  ).then((r) => r[0]);

describe("Matching an unmatched Pix (B-25c)", () => {
  it("links the same payment and income row to the order, withdraws its QR and pays it with the accrual", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await payModel(tx, w.installerB);
      const pix = bank();
      const txid = await finishB(tx, w, pix);
      const stray = await strayPix(tx, 45_000);
      const before = await snapshot(tx);

      const matched = await match(
        tx,
        owner,
        { unmatchedId: stray.unmatchedId, orderId: w.orderB, expectedDueCents: 45_000 },
        pix,
      );
      expect(matched).toMatchObject({
        paymentId: stray.paymentId,
        ledgerEntryId: stray.ledgerEntryId,
        amountCents: 45_000,
        orderStatus: "paid",
        confirmedCents: 45_000,
        dueCents: 0,
        closedChargeTxid: txid,
      });
      expect(await orderStatusOf(tx, w.orderB)).toBe("paid");

      // No money added: the same rows, the same income total, the inbox one shorter, the QR gone.
      const after = await snapshot(tx);
      expect(after).toMatchObject({
        payments: before.payments,
        income: before.income,
        entries: before.entries,
        open: String(Number(before.open) - 1),
        active: String(Number(before.active) - 1),
      });
      const [entry] = await rows<{
        order_id: string;
        city_id: string;
        description: string;
        amount_cents: string;
        method: string;
      }>(
        tx,
        sql`select l.order_id, l.city_id, l.description, l.amount_cents, l.method from ledger_entries l where l.id = ${stray.ledgerEntryId}`,
      );
      const [order] = await rows<{ city_id: string; number: number; paid_at: string }>(
        tx,
        sql`select city_id, number, paid_at from orders where id = ${w.orderB}`,
      );
      expect(entry).toEqual({
        order_id: w.orderB,
        city_id: order.city_id,
        description: `Оплата заказа #${String(order.number).padStart(4, "0")} · Pix`,
        amount_cents: "45000",
        method: "pix",
      });
      expect(new Date(order.paid_at).getTime()).toBe(stray.pix.paidAt.getTime());
      const [inbox] = await rows<{ resolved_by: string; resolved_at: Date | null }>(
        tx,
        sql`select resolved_by, resolved_at from unmatched_payments where id = ${stray.unmatchedId}`,
      );
      expect(inbox.resolved_by).toBe(owner);
      expect(inbox.resolved_at).not.toBeNull();
      expect((await pix.getCharge(txid)).state).toBe("cancelled");
      expect(
        await rows(tx, sql`select amount_cents from payout_accruals where order_id = ${w.orderB}`),
      ).toEqual([{ amount_cents: "18000" }]);

      // Every write is journalled, as the owner.
      const journal = await rows<{ entity_type: string; action: string; actor_id: string | null }>(
        tx,
        sql`select entity_type, action, actor_id from audit_events where seq > (
              select max(seq) from audit_events where entity_type = 'payment' and action = 'payment_received'
            ) order by seq`,
      );
      expect(journal.map((j) => `${j.entity_type}/${j.action}`)).toEqual(
        expect.arrayContaining([
          "pix_charge/update",
          "payment/update",
          "unmatched_payment/update",
          "ledger_entry/update",
          "order/update",
          "payout_accrual/create",
        ]),
      );
      expect(journal.find((j) => j.entity_type === "payment")?.actor_id).toBe(owner);

      // The bank's late webhook or the reconcile of the same Pix books nothing.
      const again = await bookPix(tx, systemContext("job"), stray.pix, {
        provider: "mock",
        source: "reconcile",
      });
      expect(again).toEqual({
        kind: "duplicate",
        paymentId: stray.paymentId,
        refundsReported: 0,
        refundCentsReported: 0,
      });
      expect(await snapshot(tx)).toEqual({ ...after, audit: after.audit });
    });
  });

  it("makes a smaller Pix a partial payment, and an advance on a scheduled order that Finish bills the rest of", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      await finishB(tx, w, pix);
      const part = await strayPix(tx, 20_000);
      const partial = await match(
        tx,
        owner,
        { unmatchedId: part.unmatchedId, orderId: w.orderB, expectedDueCents: 45_000 },
        pix,
      );
      expect(partial).toMatchObject({
        orderStatus: "partially_paid",
        confirmedCents: 20_000,
        dueCents: 25_000,
      });
      expect(await orderStatusOf(tx, w.orderB)).toBe("partially_paid");

      // A's order is still scheduled: the Pix is an advance; Finish then bills only the rest.
      const advance = await strayPix(tx, 10_000);
      const adv = await match(
        tx,
        owner,
        { unmatchedId: advance.unmatchedId, orderId: w.orderA, expectedDueCents: 45_000 },
        pix,
      );
      expect(adv).toMatchObject({ orderStatus: "job_scheduled", dueCents: 35_000, closedChargeTxid: null });
      expect(await orderStatusOf(tx, w.orderA)).toBe("job_scheduled");
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      const [qr] = await rows<{ amount_cents: string }>(
        tx,
        sql`select amount_cents from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      expect(qr.amount_cents).toBe("35000");
      expect(await orderStatusOf(tx, w.orderA)).toBe("partially_paid");
    });
  });

  it("refuses a stale figure, more than is owed, a paid order, a second match and a non-owner, writing nothing", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      await finishB(tx, w, pix);
      const stray = await strayPix(tx, 30_000);
      const big = await strayPix(tx, 50_000);
      const before = await snapshot(tx);

      expect(
        await code(
          match(
            tx,
            owner,
            { unmatchedId: stray.unmatchedId, orderId: w.orderB, expectedDueCents: 40_000 },
            pix,
          ),
        ),
      ).toBe("STALE");
      expect(
        await code(
          match(
            tx,
            owner,
            { unmatchedId: big.unmatchedId, orderId: w.orderB, expectedDueCents: 45_000 },
            pix,
          ),
        ),
      ).toBe("TOO_MUCH");
      expect(
        await code(
          match(
            tx,
            w.installerB,
            { unmatchedId: stray.unmatchedId, orderId: w.orderB, expectedDueCents: 45_000 },
            pix,
            "installer",
          ),
        ),
      ).toBe("FORBIDDEN");
      expect(
        await code(
          match(
            tx,
            owner,
            { unmatchedId: stray.unmatchedId, orderId: "not-a-uuid", expectedDueCents: 0 },
            pix,
          ),
        ),
      ).toBe("NOT_FOUND");
      expect(await snapshot(tx)).toEqual(before);

      await match(
        tx,
        owner,
        { unmatchedId: stray.unmatchedId, orderId: w.orderB, expectedDueCents: 45_000 },
        pix,
      );
      expect(
        await code(
          match(
            tx,
            owner,
            { unmatchedId: stray.unmatchedId, orderId: w.orderB, expectedDueCents: 15_000 },
            pix,
          ),
        ),
      ).toBe("ALREADY_MATCHED");
      // A paid order takes no Pix.
      const rest = await strayPix(tx, 15_000);
      await match(
        tx,
        owner,
        { unmatchedId: rest.unmatchedId, orderId: w.orderB, expectedDueCents: 15_000 },
        pix,
      );
      expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
      const late = await strayPix(tx, 100);
      expect(
        await code(
          match(tx, owner, { unmatchedId: late.unmatchedId, orderId: w.orderB, expectedDueCents: 0 }, pix),
        ),
      ).toBe("NOT_PAYABLE");
    });
  });

  it("writes nothing when the client paid the order's QR meanwhile or the bank cannot withdraw it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      const txid = await finishB(tx, w, pix);
      const stray = await strayPix(tx, 45_000);
      const down: PixProvider = Object.assign(Object.create(pix) as PixProvider, {
        cancelCharge: async () => {
          throw new PixError("PROVIDER_UNAVAILABLE", "bank down");
        },
      });
      const before = await snapshot(tx);
      expect(
        await code(
          match(
            tx,
            owner,
            { unmatchedId: stray.unmatchedId, orderId: w.orderB, expectedDueCents: 45_000 },
            down,
          ),
        ),
      ).toBe("PIX_UNAVAILABLE");
      pix.simulatePayment({ txid });
      expect(
        await code(
          match(
            tx,
            owner,
            { unmatchedId: stray.unmatchedId, orderId: w.orderB, expectedDueCents: 45_000 },
            pix,
          ),
        ),
      ).toBe("PIX_PAID");
      expect(await snapshot(tx)).toEqual(before);
    });
  });

  it("gives the Pix tab what each order still owes only to the owner", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await finishB(tx, w, bank());
      const stray = await strayPix(tx, 12_345);
      const asOwnerRepo = dbRepositories(tx, rowScopeOf({ role: "owner", personId: owner }));
      const data = await asOwnerRepo.finance.load();
      const number = Object.entries(data.payments).find(([, p]) => p.orderId === w.orderB)?.[0];
      expect(number).toBeDefined();
      expect(data.payments[number!]).toMatchObject({ stage: "due", dueCents: 45_000 });
      expect(data.unmatchedPix.find((p) => p.id === stray.unmatchedId)).toMatchObject({ reason: "no_txid" });

      const [accountant] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status) values ('Conta Dora', 'conta.dora@test.example', 'accountant', 'active') returning id`,
      );
      const asAccountant = dbRepositories(tx, rowScopeOf({ role: "accountant", personId: accountant!.id }));
      expect((await asAccountant.finance.load()).payments).toEqual({});
    });
  });
});
