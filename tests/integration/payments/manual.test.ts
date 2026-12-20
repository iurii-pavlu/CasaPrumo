import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ManualPaymentDraft } from "@/features/finance/manual-payment";
import { systemContext, withAudit, type DbExecutor } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter, PixError } from "@/server/payments";
import { bookPix } from "@/server/payments/booking";
import { recordManualPayment, ManualPaymentError } from "@/server/payments/manual";
import type { PixProvider } from "@/server/payments/types";
import { rowScopeOf } from "@/server/access/rows";
import { dbRepositories } from "@/server/repositories/db";
import { loadOrdersData } from "@/server/repositories/db/orders";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run, type World } from "../installer/world";

// B-27c on a real PostgreSQL, as the app role with row-level security: the owner
// records money an order received outside Pix (cash, card, transfer). An advance
// keeps the order scheduled and Finish bills only the rest; a payment on an order
// that waits for its money withdraws the active Pix QR at the bank first, moves
// the order by its confirmed payments and, once paid, accrues the installer's pay.
// A refused record writes nothing.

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

const draft = (patch: Partial<ManualPaymentDraft> = {}): ManualPaymentDraft => ({
  method: "cash",
  amount: "100",
  date: localDate(new Date()),
  note: "Recebido na visita",
  ...patch,
});

const record = (
  tx: DbExecutor,
  actorId: string,
  orderId: string,
  patch: Partial<ManualPaymentDraft>,
  expectedDueCents: number,
  provider: PixProvider = bank(),
) =>
  withAudit(tx, { actorType: "user", actorId, actorRole: "owner", channel: "web" }, (inner, audit) =>
    recordManualPayment(inner, audit, provider, actorId, { orderId, draft: draft(patch), expectedDueCents }),
  );

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof ManualPaymentError) return error.code;
    throw error;
  }
};

const counts = (tx: DbExecutor) =>
  rows<{ payments: string; ledger: string; audit: string; active: string }>(
    tx,
    sql`select (select count(*) from payments) as payments, (select count(*) from ledger_entries) as ledger,
               (select count(*) from audit_events) as audit,
               (select count(*) from pix_charges where status = 'active') as active`,
  ).then((r) => r[0]);

const payModel = (tx: DbExecutor, userId: string) =>
  asOwner(tx, () =>
    tx.execute(
      sql`insert into pay_models (user_id, type, params, effective_from)
          values (${userId}, 'pct_of_job'::pay_model_type, ${JSON.stringify({ share_bp: 4000 })}::jsonb, ${localDate(new Date())})`,
    ),
  );

/** Finishes A's job: the order then waits for the rest with an active Pix QR. */
async function finishA(tx: DbExecutor, w: World, pix: InterMockAdapter) {
  await readyToFinish(tx, w.installerA, w.jobA);
  return run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
}

describe("payments recorded by the owner (B-27c)", () => {
  it("an advance keeps the order scheduled; the rest by transfer withdraws the QR and pays the order", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await payModel(tx, w.installerA);
      const pix = bank();

      const advance = await record(tx, owner, w.orderA, { method: "cash", amount: "100,00" }, 45_000, pix);
      expect(advance).toMatchObject({
        orderStatus: "job_scheduled",
        confirmedCents: 10_000,
        dueCents: 35_000,
        closedChargeTxid: null,
        paid: null,
      });
      expect(await orderStatusOf(tx, w.orderA)).toBe("job_scheduled");
      const [payment] = await rows<{
        method: string;
        recorded_by: string;
        raw_ref: string;
        txid: string | null;
        e2e_id: string | null;
      }>(
        tx,
        sql`select method, recorded_by, raw_ref, txid, e2e_id from payments where id = ${advance.paymentId}`,
      );
      expect(payment).toEqual({
        method: "cash",
        recorded_by: owner,
        raw_ref: "manual",
        txid: null,
        e2e_id: null,
      });
      const [income] = await rows<{
        type: string;
        category: string;
        method: string;
        description: string;
        order_id: string;
      }>(
        tx,
        sql`select type, category, method, description, order_id from ledger_entries where payment_id = ${advance.paymentId}`,
      );
      expect(income).toMatchObject({
        type: "income",
        category: "services",
        method: "cash",
        order_id: w.orderA,
      });
      expect(income.description).toMatch(/^Оплата заказа #\d{4} · наличные$/);

      // The order card offers «Оплата получена» with what is still due (B-27c-b).
      const board = await loadOrdersData(tx, { payments: true });
      expect(board.onServer).toBe(true);
      expect(board.payments[advance.orderNumber]).toEqual({
        orderId: w.orderA,
        stage: "advance",
        finalCents: 45_000,
        confirmedCents: 10_000,
        dueCents: 35_000,
      });

      // Finish bills only the rest: a QR for R$ 350,00.
      const finished = await finishA(tx, w, pix);
      expect(finished.job.status).toBe("awaitingPayment");
      expect(await orderStatusOf(tx, w.orderA)).toBe("partially_paid");
      expect((await loadOrdersData(tx, { payments: true })).payments[advance.orderNumber]).toMatchObject({
        stage: "due",
        dueCents: 35_000,
      });
      const [qr] = await rows<{ txid: string; amount_cents: string }>(
        tx,
        sql`select txid, amount_cents from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      expect(Number(qr.amount_cents)).toBe(35_000);

      // A figure the screen showed before the advance is refused: money is never counted twice.
      expect(await code(record(tx, owner, w.orderA, { amount: "350" }, 45_000, pix))).toBe("STALE");

      const rest = await record(tx, owner, w.orderA, { method: "transfer", amount: "350" }, 35_000, pix);
      expect(rest).toMatchObject({
        orderStatus: "paid",
        confirmedCents: 45_000,
        dueCents: 0,
        closedChargeTxid: qr.txid,
      });
      expect(rest.paid?.accrual.accrued).toEqual([
        expect.objectContaining({ userId: w.installerA, amountCents: 18_000 }),
      ]);
      expect(await orderStatusOf(tx, w.orderA)).toBe("paid");
      expect((await loadOrdersData(tx, { payments: true })).payments[rest.orderNumber]).toBeUndefined();
      // Withdrawn at the bank and closed here: the client cannot pay the old QR any more.
      expect((await pix.getCharge(qr.txid)).state).toBe("cancelled");
      const [charge] = await rows<{ status: string }>(
        tx,
        sql`select status from pix_charges where txid = ${qr.txid}`,
      );
      expect(charge.status).toBe("cancelled");

      const journal = await rows<{
        section: string;
        action: string;
        entity_type: string;
        summary_ru: string;
      }>(
        tx,
        sql`select section, action, entity_type, summary_ru from audit_events
            where entity_id in (${rest.paymentId}, ${w.orderA}) or (entity_type = 'pix_charge' and diff->'after'->>'txid' = ${qr.txid}
              and action = 'update')
            order by seq`,
      );
      expect(journal.map((e) => `${e.section}/${e.action}/${e.entity_type}`)).toEqual(
        expect.arrayContaining([
          "finance/update/pix_charge",
          "finance/payment_received/payment",
          "orders/update/order",
        ]),
      );
      expect(journal.find((e) => e.entity_type === "payment")?.summary_ru).toMatch(
        /^Оплата по заказу #\d{4}: перевод R\$ 350,00, записал владелец$/,
      );
      // The order's money state holds (invariant 2, checked at commit by the database).
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("a payment that covers part of what is due keeps the order partially paid and closes the old QR", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      await finishA(tx, w, pix);
      expect(await orderStatusOf(tx, w.orderA)).toBe("awaiting_payment");
      const done = await record(tx, owner, w.orderA, { method: "card", amount: "50" }, 45_000, pix);
      expect(done).toMatchObject({ orderStatus: "partially_paid", dueCents: 40_000, paid: null });
      expect(done.closedChargeTxid).not.toBeNull();
      const open = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      expect(Number(open[0]!.n)).toBe(0);
      // The next Finish of the job (the installer's "new QR") bills the rest.
      const again = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      expect(again.job.pix).toMatchObject({ state: "active", amountCents: 40_000 });
      // The order's money state holds (invariant 2, checked at commit by the database).
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("a backdated payment keeps its day in the books", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const day = localDate(new Date(Date.now() - 3 * 86_400_000));
      const done = await record(tx, owner, w.orderA, { date: day }, 45_000);
      const [payment] = await rows<{ paid_at: Date }>(
        tx,
        sql`select paid_at from payments where id = ${done.paymentId}`,
      );
      expect(new Date(payment.paid_at).toISOString()).toBe(new Date(`${day}T12:00:00-03:00`).toISOString());
      const [income] = await rows<{ date: string }>(
        tx,
        sql`select date::text from ledger_entries where payment_id = ${done.paymentId}`,
      );
      expect(income.date).toBe(day);
      // The order's money state holds (invariant 2, checked at commit by the database).
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("refuses a bad form, an order that takes no money, someone who is not the owner; nothing is written", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const before = await counts(tx);
      const err = async (p: Promise<unknown>) => {
        try {
          await p;
        } catch (error) {
          if (error instanceof ManualPaymentError) return error.errors;
          throw error;
        }
        throw new Error("saved");
      };
      expect(await err(record(tx, owner, w.orderA, { amount: "450,01" }, 45_000))).toEqual({
        amount: "overDue",
      });
      expect(await err(record(tx, owner, w.orderA, { method: "pix" }, 45_000))).toEqual({ method: "method" });
      expect(await err(record(tx, owner, w.orderA, { amount: "0" }, 45_000))).toEqual({ amount: "amount" });
      expect(await err(record(tx, owner, w.orderA, { date: "2999-01-01" }, 45_000))).toEqual({
        date: "future",
      });
      expect(await err(record(tx, owner, w.orderA, { note: "x".repeat(201) }, 45_000))).toEqual({
        note: "note",
      });

      expect(await code(record(tx, w.installerA, w.orderA, {}, 45_000))).toBe("FORBIDDEN");
      expect(await code(record(tx, owner, "not-a-uuid", {}, 45_000))).toBe("NOT_FOUND");
      expect(await code(record(tx, owner, "00000000-0000-4000-8000-000000000000", {}, 45_000))).toBe(
        "NOT_FOUND",
      );
      const orderIn = async (status: string) =>
        (
          await rows<{ id: string }>(
            tx,
            sql`insert into orders (client_id, city_id, title, status, final_amount_cents)
                select c.id, c.city_id, 'Persiana', ${status}::order_status, 45000
                from clients c where c.city_id is not null order by c.name limit 1 returning id`,
          )
        )[0]!.id;
      const lead = await orderIn("new_lead");
      const quoted = await orderIn("quote_sent");
      const before2 = await counts(tx);
      expect(await code(record(tx, owner, lead, {}, 45_000))).toBe("NOT_PAYABLE");
      expect(await code(record(tx, owner, quoted, {}, 45_000))).toBe("NOT_PAYABLE");
      expect(await counts(tx)).toEqual(before2);
      expect(await counts(tx)).toEqual(before);
    });
  });

  it("writes nothing when the client paid the QR meanwhile, or the bank cannot withdraw it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      await finishA(tx, w, pix);
      const before = await counts(tx);

      const down: PixProvider = Object.assign(Object.create(pix) as PixProvider, {
        cancelCharge: () => Promise.reject(new PixError("PROVIDER_UNAVAILABLE", "bank down")),
      });
      expect(await code(record(tx, owner, w.orderA, { amount: "450" }, 45_000, down))).toBe(
        "PIX_UNAVAILABLE",
      );
      expect(await counts(tx)).toEqual(before);

      const [qr] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      pix.simulatePayment({ txid: qr.txid });
      expect(await code(record(tx, owner, w.orderA, { amount: "450" }, 45_000, pix))).toBe("PIX_PAID");
      expect(await counts(tx)).toEqual(before);
      expect(await orderStatusOf(tx, w.orderA)).toBe("awaiting_payment");
    });
  });

  it("a Pix booked while the screen was open: the old figure is refused and nothing is counted twice", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      await finishA(tx, w, pix);
      const [qr] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      // The client pays part of the QR and the bank's notice is booked first.
      const { pix: received } = pix.simulatePayment({ txid: qr.txid, amountCents: 20_000 });
      await bookPix(tx, systemContext("webhook"), received, { provider: "mock", source: "webhook" });
      expect(await orderStatusOf(tx, w.orderA)).toBe("partially_paid");
      const before = await counts(tx);
      // The owner's screen still shows R$ 450,00 due.
      expect(await code(record(tx, owner, w.orderA, { amount: "450" }, 45_000, pix))).toBe("STALE");
      expect(await counts(tx)).toEqual(before);
      // With the figure as it is now, the rest is recorded.
      const rest = await record(tx, owner, w.orderA, { amount: "250" }, 25_000, pix);
      expect(rest).toMatchObject({ orderStatus: "paid", confirmedCents: 45_000, dueCents: 0 });
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("a QR the bank withdrew for an attempt that was then rolled back is closed by the next attempt", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const pix = bank();
      await finishA(tx, w, pix);
      const [qr] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      // The bank withdrew the QR, but our transaction did not commit: our row still says active.
      expect((await pix.cancelCharge(qr.txid)).state).toBe("cancelled");
      const done = await record(tx, owner, w.orderA, { amount: "450" }, 45_000, pix);
      expect(done).toMatchObject({ orderStatus: "paid", closedChargeTxid: qr.txid });
      const [charge] = await rows<{ status: string }>(
        tx,
        sql`select status from pix_charges where txid = ${qr.txid}`,
      );
      expect(charge.status).toBe("cancelled");
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("only the owner's order card carries the payment totals (B-27c-b)", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const advance = await record(tx, owner, w.orderA, { amount: "100" }, 45_000);
      const asOwnerRepo = dbRepositories(tx, rowScopeOf({ role: "owner", personId: owner }));
      expect((await asOwnerRepo.orders.load()).payments[advance.orderNumber]).toMatchObject({
        confirmedCents: 10_000,
        dueCents: 35_000,
      });
      // The demo team has no manager; add one.
      const [manager] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status)
            values ('Gerente Teste', 'gerente@test.example', 'manager', 'active') returning id`,
      );
      const asManager = dbRepositories(tx, rowScopeOf({ role: "manager", personId: manager!.id }));
      const board = await asManager.orders.load();
      expect(board.orders.length).toBeGreaterThan(0);
      expect(board.payments).toEqual({});
    });
  });
});
