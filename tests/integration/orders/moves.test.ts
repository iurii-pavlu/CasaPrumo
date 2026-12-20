import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { MoveDraft } from "@/features/orders/move-form";
import { withAudit, type DbExecutor } from "@/server/audit";
import { MoveError, moveOrder } from "@/server/orders/moves";
import { createMemoryPixStore, InterMockAdapter, PixError } from "@/server/payments";
import { recordManualPayment } from "@/server/payments/manual";
import type { PixProvider } from "@/server/payments/types";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run, type World } from "../installer/world";

// B-14 on a real PostgreSQL, as the app role with row-level security: the owner
// or a manager moves an order between the board's columns. A lost order keeps
// its refusal reason; «Сдано и оплачено» is the owner's: covered by confirmed
// payments it is a plain paid order, otherwise the owner's override of
// invariant 2 with a reason, which withdraws an open Pix QR first and accrues
// the installers' pay. Every move has its journal entry; a refused move writes
// nothing.

function bank() {
  return new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
}

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const personOf = async (tx: DbExecutor, role: "owner" | "manager") => {
  const [found] = await rows<{ id: string }>(
    tx,
    sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
  );
  if (found) return found.id;
  return (
    await rows<{ id: string }>(
      tx,
      sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', ${role}, 'active') returning id`,
    )
  )[0]!.id;
};

const labelOf = async (tx: DbExecutor, orderId: string) => {
  const [order] = await rows<{ number: number }>(tx, sql`select number from orders where id = ${orderId}`);
  return `#${String(order!.number).padStart(4, "0")}`;
};

const move = (
  tx: DbExecutor,
  actorId: string,
  orderNumber: string,
  draft: MoveDraft,
  provider: PixProvider = bank(),
) =>
  withAudit(tx, { actorType: "user", actorId, actorRole: "owner", channel: "web" }, (inner, audit) =>
    moveOrder(inner, audit, provider, actorId, { orderNumber, draft }),
  );

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof MoveError) return error.code;
    throw error;
  }
};

const auditCount = (tx: DbExecutor) =>
  rows<{ n: string }>(tx, sql`select count(*) as n from audit_events`).then((r) => Number(r[0]!.n));

const summaries = (tx: DbExecutor, orderId: string) =>
  rows<{ summary_ru: string }>(
    tx,
    sql`select summary_ru from audit_events where entity_type = 'order' and entity_id = ${orderId} order by seq`,
  ).then((r) => r.map((e) => e.summary_ru));

/** A fresh lead without a job or an amount. */
const newLead = async (tx: DbExecutor) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`insert into orders (client_id, city_id, title, status)
          select c.id, c.city_id, 'Varão no quarto', 'new_lead'
          from clients c where c.city_id is not null order by c.name limit 1
          returning id`,
    )
  )[0]!.id;

async function finishA(tx: DbExecutor, w: World, pix: PixProvider) {
  await readyToFinish(tx, w.installerA, w.jobA);
  return run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
}

describe("pipeline moves on the server (B-14)", () => {
  it("a manager moves a lead along, loses it with a reason and brings it back", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const id = await newLead(tx);
      const label = await labelOf(tx, id);

      expect(await move(tx, manager, label, { from: "new_lead", to: "quote_sent" })).toMatchObject({
        status: "quote_sent",
        overridden: false,
      });
      // A move from a column the order has left is refused: another device moved it.
      expect(await code(move(tx, manager, label, { from: "new_lead", to: "visit_scheduled" }))).toBe("STALE");
      expect(await code(move(tx, manager, label, { from: "quote_sent", to: "lost" }))).toBe("INVALID");
      await move(tx, manager, label, { from: "quote_sent", to: "lost", refusalReason: "too_expensive" });
      const [lost] = await rows<{ status: string; lost_reason: string }>(
        tx,
        sql`select status, lost_reason from orders where id = ${id}`,
      );
      expect(lost).toEqual({ status: "lost", lost_reason: "too_expensive" });
      await move(tx, manager, label, { from: "lost", to: "new_lead" });
      const [back] = await rows<{ status: string; lost_reason: string | null }>(
        tx,
        sql`select status, lost_reason from orders where id = ${id}`,
      );
      expect(back).toEqual({ status: "new_lead", lost_reason: null });

      expect(await summaries(tx, id)).toEqual([
        `Заказ ${label}: Новая заявка → Смета отправлена`,
        `Заказ ${label} потерян: дорого`,
        `Заказ ${label}: Потерян → Новая заявка`,
      ]);

      // Only the owner marks paid, and only an order with an agreed amount.
      const before = await auditCount(tx);
      expect(
        await code(move(tx, manager, label, { from: "new_lead", to: "paid", overrideReason: "Pago" })),
      ).toBe("OWNER_ONLY");
      const owner = await personOf(tx, "owner");
      expect(
        await code(
          move(tx, owner, label, { from: "new_lead", to: "paid", overrideReason: "Pago em dinheiro" }),
        ),
      ).toBe("NO_AMOUNT");
      expect(await code(move(tx, owner, "#9999", { from: "new_lead", to: "quote_sent" }))).toBe("NOT_FOUND");
      expect(await auditCount(tx)).toBe(before);
    });
  });

  it("the owner's manual paid mark needs a reason, keeps it on the order and accrues the pay", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into pay_models (user_id, type, params, effective_from)
              values (${w.installerA}, 'pct_of_job'::pay_model_type, ${JSON.stringify({ share_bp: 4000 })}::jsonb, ${localDate(new Date())})`,
        ),
      );
      const label = await labelOf(tx, w.orderA);

      expect(await code(move(tx, owner, label, { from: "job_scheduled", to: "paid" }))).toBe(
        "OVERRIDE_REQUIRED",
      );
      expect(
        await code(move(tx, owner, label, { from: "job_scheduled", to: "paid", overrideReason: "  ok " })),
      ).toBe("INVALID");

      const moved = await move(tx, owner, label, {
        from: "job_scheduled",
        to: "paid",
        overrideReason: "Cliente pagou em dinheiro, registro depois",
      });
      expect(moved).toMatchObject({
        status: "paid",
        dbStatus: "paid",
        overridden: true,
        closedChargeTxid: null,
      });
      expect(moved.paid?.accrual.accrued).toEqual([
        expect.objectContaining({ userId: w.installerA, amountCents: 18_000 }),
      ]);
      const [order] = await rows<{ status: string; paid_override_by: string; paid_override_reason: string }>(
        tx,
        sql`select status, paid_override_by, paid_override_reason from orders where id = ${w.orderA}`,
      );
      expect(order).toEqual({
        status: "paid",
        paid_override_by: owner,
        paid_override_reason: "Cliente pagou em dinheiro, registro depois",
      });
      expect(await summaries(tx, w.orderA)).toContain(
        `Владелец отметил заказ ${label} оплаченным вручную: подтверждено R$ 0,00 из R$ 450,00. Причина: Cliente pagou em dinheiro, registro depois`,
      );
      // No payment and no income row is invented.
      const [money] = await rows<{ payments: string; ledger: string }>(
        tx,
        sql`select (select count(*) from payments where order_id = ${w.orderA}) as payments,
                   (select count(*) from ledger_entries where order_id = ${w.orderA}) as ledger`,
      );
      expect(money).toEqual({ payments: "0", ledger: "0" });

      // A paid order stays paid.
      expect(await code(move(tx, owner, label, { from: "paid", to: "job_scheduled" }))).toBe("NOT_ALLOWED");
      // The order's money state holds (invariant 2, checked at commit by the database).
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("an order that waits for its money only leaves by being paid; the override withdraws its Pix QR", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const pix = bank();
      await finishA(tx, w, pix);
      expect(await orderStatusOf(tx, w.orderA)).toBe("awaiting_payment");
      const label = await labelOf(tx, w.orderA);

      expect(
        await code(
          move(tx, manager, label, { from: "job_scheduled", to: "lost", refusalReason: "no_reply" }),
        ),
      ).toBe("MONEY_OWED");
      expect(await code(move(tx, manager, label, { from: "job_scheduled", to: "quote_sent" }))).toBe(
        "MONEY_OWED",
      );

      const [qr] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      const moved = await move(
        tx,
        owner,
        label,
        { from: "job_scheduled", to: "paid", overrideReason: "Transferência conferida no extrato" },
        pix,
      );
      expect(moved).toMatchObject({ overridden: true, closedChargeTxid: qr!.txid });
      expect((await pix.getCharge(qr!.txid)).state).toBe("cancelled");
      const [charge] = await rows<{ status: string }>(
        tx,
        sql`select status from pix_charges where txid = ${qr!.txid}`,
      );
      expect(charge!.status).toBe("cancelled");
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("payments that cover the amount make a plain paid order; an advance or a running job blocks other moves", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const labelA = await labelOf(tx, w.orderA);
      const labelB = await labelOf(tx, w.orderB);
      const pay = (orderId: string, amount: string, due: number) =>
        withAudit(
          tx,
          { actorType: "user", actorId: owner, actorRole: "owner", channel: "web" },
          (inner, audit) =>
            recordManualPayment(inner, audit, bank(), owner, {
              orderId,
              draft: { method: "cash", amount, date: localDate(new Date()), note: "" },
              expectedDueCents: due,
            }),
        );

      // An advance: the order cannot be lost until the money is refunded.
      await pay(w.orderB, "100", 45_000);
      expect(
        await code(
          move(tx, manager, labelB, { from: "job_scheduled", to: "lost", refusalReason: "postponed" }),
        ),
      ).toBe("HAS_PAYMENTS");

      // A job under way holds the order where it is.
      await run(tx, w.installerA, w.jobA, { type: "start" });
      expect(await code(move(tx, manager, labelA, { from: "job_scheduled", to: "visit_scheduled" }))).toBe(
        "JOB_IN_PROGRESS",
      );
      await asOwner(tx, () => tx.execute(sql`update jobs set started_at = null where id = ${w.jobA}`));

      // Paid in full in advance: a plain paid mark, no override, paid at the payment's time.
      await pay(w.orderA, "450", 45_000);
      const moved = await move(tx, owner, labelA, { from: "job_scheduled", to: "paid" });
      expect(moved).toMatchObject({ status: "paid", overridden: false });
      const [order] = await rows<{ paid_override_by: string | null; paid_at: Date }>(
        tx,
        sql`select paid_override_by, paid_at from orders where id = ${w.orderA}`,
      );
      expect(order!.paid_override_by).toBeNull();
      expect(await summaries(tx, w.orderA)).toContain(
        `Заказ ${labelA} оплачен: подтверждено R$ 450,00 из R$ 450,00`,
      );
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("refuses an installer", async () => {
    await inWorld(async (tx, w) => {
      const label = await labelOf(tx, w.orderA);
      expect(await code(move(tx, w.installerA, label, { from: "job_scheduled", to: "quote_sent" }))).toBe(
        "FORBIDDEN",
      );
    });
  });

  it("the override writes nothing when the client paid the QR meanwhile or the bank cannot withdraw it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const pix = bank();
      await finishA(tx, w, pix);
      const label = await labelOf(tx, w.orderA);
      const mark = { from: "job_scheduled", to: "paid", overrideReason: "Dinheiro na mão" } as const;
      const before = await auditCount(tx);

      // Only the owner marks paid; a screen that showed another column is stale.
      expect(await code(move(tx, manager, label, mark, pix))).toBe("OWNER_ONLY");
      expect(await code(move(tx, owner, label, { ...mark, from: "quote_sent" }, pix))).toBe("STALE");

      const down: PixProvider = Object.assign(Object.create(pix) as PixProvider, {
        cancelCharge: () => Promise.reject(new PixError("PROVIDER_UNAVAILABLE", "bank down")),
      });
      expect(await code(move(tx, owner, label, mark, down))).toBe("PIX_UNAVAILABLE");

      const [qr] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      pix.simulatePayment({ txid: qr!.txid });
      expect(await code(move(tx, owner, label, mark, pix))).toBe("PIX_PAID");

      expect(await orderStatusOf(tx, w.orderA)).toBe("awaiting_payment");
      expect(await auditCount(tx)).toBe(before);
      const [accruals] = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from payout_accruals where order_id = ${w.orderA}`,
      );
      expect(Number(accruals!.n)).toBe(0);
    });
  });
});
