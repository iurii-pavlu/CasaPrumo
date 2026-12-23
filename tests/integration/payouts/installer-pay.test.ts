import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { recordManualPayment } from "@/server/payments/manual";
import { orderMargin } from "@/server/margin/inputs";
import {
  accrueLateInstallerPay,
  payInstallerPayout,
  PayoutError,
  setPayModel,
  unaccruedOrders,
  undoInstallerPayout,
} from "@/server/payouts/payouts";
import { loadFinanceData } from "@/server/repositories/db/finance";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, readyToFinish, run } from "../installer/world";

// B-47 finding B2 on a real PostgreSQL, as the app role with row-level security:
// the owner sets an installer's percentage of each job from a day, the accrual of
// a paid order uses it, and the owner pays the month with one ledger expense (or
// undoes it with a reason). A paid order whose installer had no pay model stays
// visible to the owner. Every write is journalled; a refused one writes nothing.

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

const as = <T>(
  tx: DbExecutor,
  actorId: string,
  role: "owner" | "manager",
  work: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
) => withAudit(tx, { actorType: "user", actorId, actorRole: role, channel: "web" }, work);

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof PayoutError) return error.code;
    throw error;
  }
};

const bank = () => new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
const today = () => localDate(new Date());
/** The São Paulo day `n` days from today. */
const at = (n: number) => {
  const d = new Date(`${today()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Finishes the job and records the whole R$ 450,00 by transfer: the order turns paid. */
async function payOrder(tx: DbExecutor, owner: string, installer: string, job: string, orderId: string) {
  const pix = bank();
  await readyToFinish(tx, installer, job);
  await run(tx, installer, job, { type: "finish" }, undefined, pix);
  return as(tx, owner, "owner", (inner, audit) =>
    recordManualPayment(inner, audit, pix, owner, {
      orderId,
      draft: { method: "transfer", amount: "450", date: today(), note: "" },
      expectedDueCents: 45_000,
    }),
  );
}

const payoutsOf = (tx: DbExecutor, userId: string) =>
  rows<{ id: string; period_start: string; amount_cents: string; status: string; method: string | null }>(
    tx,
    sql`select id, period_start::text, amount_cents::text, status, method from payouts where user_id = ${userId} order by period_start`,
  );

const setModel = (tx: DbExecutor, owner: string, userId: string, shareBp: number, effectiveFrom = today()) =>
  as(tx, owner, "owner", (inner, audit) =>
    setPayModel(inner, audit, owner, { userId, shareBp, effectiveFrom }),
  );

describe("installer pay models and payouts (B-47 B2)", () => {
  it("the owner sets a percentage from today; it is refused in the past, too far ahead, twice, by a manager or for the owner", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");

      const saved = await setModel(tx, owner, w.installerB, 4_000);
      expect(saved.replaced).toBe(false);
      const [model] = await rows<{
        type: string;
        params: unknown;
        effective_from: string;
        created_by: string;
      }>(
        tx,
        sql`select type, params, effective_from::text, created_by from pay_models where id = ${saved.payModelId}`,
      );
      expect(model).toEqual({
        type: "pct_of_job",
        params: { share_bp: 4_000 },
        effective_from: today(),
        created_by: owner,
      });
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${saved.payModelId}`,
      );
      expect(entry!.summary_ru).toMatch(
        /^Модель оплаты Mestre Dois: 40% от каждой работы с \d\d\.\d\d\.\d{4} \(модели не было\)$/,
      );

      expect(await code(setModel(tx, owner, w.installerB, 4_000))).toBe("INVALID");
      expect(await code(setModel(tx, owner, w.installerB, 3_000, at(-1)))).toBe("INVALID");
      expect(await code(setModel(tx, owner, w.installerB, 3_000, at(400)))).toBe("INVALID");
      expect(await code(setModel(tx, owner, w.installerB, 0))).toBe("INVALID");
      expect(await code(setModel(tx, owner, w.installerB, 10_001))).toBe("INVALID");
      expect(await code(setModel(tx, owner, owner, 3_000))).toBe("NOT_FOUND");
      expect(
        await code(
          as(tx, manager, "manager", (inner, audit) =>
            setPayModel(inner, audit, manager, {
              userId: w.installerB,
              shareBp: 3_000,
              effectiveFrom: today(),
            }),
          ),
        ),
      ).toBe("FORBIDDEN");

      // The same day again, unused: replaced. A later day: a new row.
      expect(await setModel(tx, owner, w.installerB, 3_500)).toEqual({
        payModelId: saved.payModelId,
        replaced: true,
      });
      const next = await setModel(tx, owner, w.installerB, 4_500, at(30));
      expect(next.replaced).toBe(false);
      const all = await rows<{ share: number }>(
        tx,
        sql`select (params ->> 'share_bp')::int as share from pay_models where user_id = ${w.installerB} order by effective_from`,
      );
      expect(all).toEqual([{ share: 3_500 }, { share: 4_500 }]);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("an order paid without a pay model stays visible to the owner; a model saved later accrues nothing for it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const paid = await payOrder(tx, owner, w.installerB, w.jobB, w.orderB);
      expect(paid.paid?.accrual.skipped).toEqual([
        expect.objectContaining({ userId: w.installerB, reason: "no_pay_model" }),
      ]);
      // The demo seed's paid orders carry no accruals either; look at this order only.
      const ofB = async () =>
        (await asOwner(tx, () => unaccruedOrders(tx))).filter((u) => u.orderId === w.orderB);
      const listed = await ofB();
      expect(listed).toEqual([
        expect.objectContaining({
          orderId: w.orderB,
          userId: w.installerB,
          name: "Mestre Dois",
          paidOn: today(),
          finalAmountCents: 45_000,
          orderShareBp: 10_000,
          firstModelFrom: null,
        }),
      ]);

      // A model saved afterwards (the same day) does not accrue the paid order, and it stays listed.
      const saved = await setModel(tx, owner, w.installerB, 4_000);
      expect(await rows(tx, sql`select 1 from payout_accruals where order_id = ${w.orderB}`)).toEqual([]);
      expect((await ofB())[0]).toMatchObject({ firstModelFrom: today() });

      // Monthly pay in force that day is payroll: not listed.
      await rows(tx, sql`delete from pay_models where id = ${saved.payModelId}`);
      await rows(
        tx,
        sql`insert into pay_models (user_id, type, params, effective_from)
            values (${w.installerB}, 'fixed', '{"monthly_cents": 300000}'::jsonb, ${today()})`,
      );
      expect(await ofB()).toEqual([]);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("the owner accrues a paid order from before the pay model by hand, once, into this month, and the margin agrees (owner's decision)", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      await payOrder(tx, owner, w.installerB, w.jobB, w.orderB);
      // The installer's first model starts tomorrow: the order was paid before it.
      await setModel(tx, owner, w.installerB, 5_000, at(1));
      const ofB = async () =>
        (await asOwner(tx, () => unaccruedOrders(tx))).filter((u) => u.orderId === w.orderB);
      expect(await ofB()).toEqual([
        expect.objectContaining({ firstModelFrom: at(1), firstModelShareBp: 5_000, amountCents: 22_500 }),
      ]);
      const accrue = (actor: string, role: "owner" | "manager", expected: number) =>
        as(tx, actor, role, (inner, audit) =>
          accrueLateInstallerPay(inner, audit, actor, {
            orderId: w.orderB,
            userId: w.installerB,
            expectedAmountCents: expected,
          }),
        );
      expect(await code(accrue(manager, "manager", 22_500))).toBe("FORBIDDEN");
      expect(await code(accrue(owner, "owner", 18_000))).toBe("STALE");
      const done = await accrue(owner, "owner", 22_500);
      expect(done.amountCents).toBe(22_500);
      expect(await code(accrue(owner, "owner", 22_500))).toBe("ALREADY_ACCRUED");
      expect(await ofB()).toEqual([]);

      const [accrual] = await rows<{ amount_cents: string; rate_bp: number; period_start: string }>(
        tx,
        sql`select a.amount_cents::text, a.rate_bp, p.period_start::text from payout_accruals a
            join payouts p on p.id = a.payout_id where a.order_id = ${w.orderB} and a.user_id = ${w.installerB}`,
      );
      expect(accrual).toEqual({
        amount_cents: "22500",
        rate_bp: 5_000,
        period_start: `${today().slice(0, 7)}-01`,
      });
      const [line] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${done.accrualId}`,
      );
      expect(line!.summary_ru).toMatch(
        /^Начислено позднее R\$ 225,00 для Mestre Dois за заказ #\d{4}, оплаченный \d\d\.\d\d\.\d{4} до модели оплаты \(50% по модели с /,
      );
      // The margin counts the pay with the model it was accrued with, not the default share.
      const margin = await asOwner(tx, () => orderMargin(tx, w.orderB, new Date()));
      expect(margin!.breakdown.installerCents).toBe(22_500);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("refuses a late accrual without a model, or with monthly pay", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      await payOrder(tx, owner, w.installerB, w.jobB, w.orderB);
      const accrue = () =>
        as(tx, owner, "owner", (inner, audit) =>
          accrueLateInstallerPay(inner, audit, owner, {
            orderId: w.orderB,
            userId: w.installerB,
            expectedAmountCents: 18_000,
          }),
        );
      expect(await code(accrue())).toBe("NO_MODEL");
      await rows(
        tx,
        sql`insert into pay_models (user_id, type, params, effective_from)
            values (${w.installerB}, 'fixed', '{"monthly_cents": 300000}'::jsonb, ${at(1)})`,
      );
      expect(
        (await asOwner(tx, () => unaccruedOrders(tx))).find((u) => u.orderId === w.orderB),
      ).toMatchObject({
        amountCents: null,
      });
      expect(await code(accrue())).toBe("MONTHLY_PAY");
      expect(await rows(tx, sql`select 1 from payout_accruals where order_id = ${w.orderB}`)).toEqual([]);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("pays a month with one ledger expense, refuses another amount or a second payment, and undoes it with a reason", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      await setModel(tx, owner, w.installerB, 4_000);
      await payOrder(tx, owner, w.installerB, w.jobB, w.orderB);
      const [payout] = await payoutsOf(tx, w.installerB);
      expect(payout).toMatchObject({ amount_cents: "18000", status: "due" });
      // The installer's model saved today is in force for an order paid today: R$ 180,00 accrued.
      expect((await asOwner(tx, () => unaccruedOrders(tx))).some((u) => u.orderId === w.orderB)).toBe(false);

      // B-47 review: a new percentage from today would make tonight's margin count R$ 225,00 for the
      // order already accrued at R$ 180,00. It starts tomorrow at the earliest.
      expect(await code(setModel(tx, owner, w.installerB, 5_000))).toBe("IN_USE");
      expect(await code(setModel(tx, owner, w.installerB, 5_000, at(1)))).toBe("saved");
      expect(
        await rows(
          tx,
          sql`select 1 from pay_models where user_id = ${w.installerB} and effective_from = ${today()}
                           and params ->> 'share_bp' = '5000'`,
        ),
      ).toEqual([]);

      const pay = (expected: number, patch: Partial<{ method: string; paidOn: string }> = {}) =>
        as(tx, owner, "owner", (inner, audit) =>
          payInstallerPayout(inner, audit, owner, {
            payoutId: payout!.id,
            expectedAmountCents: expected,
            method: patch.method ?? "pix",
            paidOn: patch.paidOn ?? today(),
          }),
        );
      expect(await code(pay(17_999))).toBe("STALE");
      expect(await code(pay(18_000, { method: "boleto" }))).toBe("INVALID");
      expect(await code(pay(18_000, { paidOn: "2019-12-31" }))).toBe("INVALID");
      expect(await code(pay(18_000, { paidOn: "2099-01-01" }))).toBe("INVALID");

      // Paid yesterday, recorded today: the tab shows the day the money left (B-47 review).
      const paid = await pay(18_000, { paidOn: at(-1) });
      expect(paid.amountCents).toBe(18_000);
      const tab = await asOwner(tx, () => loadFinanceData(tx));
      expect(tab.payouts.find((p) => p.id === payout!.id)).toMatchObject({ status: "paid", paidOn: at(-1) });
      const [entry] = await rows<{
        type: string;
        category: string;
        amount_cents: string;
        date: string;
        method: string;
        payout_id: string;
        person_id: string;
        city_id: string | null;
        description: string;
      }>(
        tx,
        sql`select type, category, amount_cents::text, date::text, method, payout_id, person_id, city_id, description
            from ledger_entries where id = ${paid.ledgerEntryId}`,
      );
      const [order] = await rows<{ city_id: string }>(
        tx,
        sql`select city_id from orders where id = ${w.orderB}`,
      );
      expect(entry).toMatchObject({
        type: "expense",
        category: "payouts",
        amount_cents: "18000",
        date: at(-1),
        method: "pix",
        payout_id: payout!.id,
        person_id: w.installerB,
        city_id: order!.city_id,
      });
      expect(entry!.description).toMatch(/^Выплата мастеру Mestre Dois: /);
      expect((await payoutsOf(tx, w.installerB))[0]).toMatchObject({ status: "paid", method: "pix" });
      expect(await code(pay(18_000))).toBe("NOT_DUE");
      const journal = await rows<{ entity_type: string; summary_ru: string }>(
        tx,
        sql`select entity_type, summary_ru from audit_events
            where entity_id in (${payout!.id}, ${paid.ledgerEntryId}) and action in ('update', 'create') order by seq`,
      );
      expect(journal.map((j) => j.entity_type)).toEqual(expect.arrayContaining(["payout", "ledger_entry"]));
      expect(journal.some((j) => /^Выплачено Mestre Dois за .+: R\$ 180,00 \(Pix, /.test(j.summary_ru))).toBe(
        true,
      );

      // Undo: a reason is needed; the payout is due again and the expense is gone.
      const undo = (reason: string) =>
        as(tx, owner, "owner", (inner, audit) =>
          undoInstallerPayout(inner, audit, owner, { payoutId: payout!.id, reason }),
        );
      expect(await code(undo("ok"))).toBe("INVALID");
      expect(await undo("Pix devolvido pelo banco")).toEqual({ amountCents: 18_000 });
      expect((await payoutsOf(tx, w.installerB))[0]).toMatchObject({ status: "due", method: null });
      const [deleted] = await rows<{ deleted: boolean }>(
        tx,
        sql`select deleted_at is not null as deleted from ledger_entries where id = ${paid.ledgerEntryId}`,
      );
      expect(deleted).toEqual({ deleted: true });
      expect(await code(undo("Pix devolvido pelo banco"))).toBe("NOT_DUE");
      // Paid again: a new expense row.
      const again = await pay(18_000, { method: "cash" });
      expect(again.ledgerEntryId).not.toBe(paid.ledgerEntryId);
      await tx.execute(sql`set constraints all immediate`);
    });
  });

  it("after a month is paid, a later order of that month goes to the next payout; an empty payout is not paid", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      await setModel(tx, owner, w.installerB, 4_000);
      await payOrder(tx, owner, w.installerB, w.jobB, w.orderB);
      const [first] = await payoutsOf(tx, w.installerB);
      await as(tx, owner, "owner", (inner, audit) =>
        payInstallerPayout(inner, audit, owner, {
          payoutId: first!.id,
          expectedAmountCents: 18_000,
          method: "transfer",
          paidOn: today(),
        }),
      );
      const second = await w.addJob({
        installer: w.installerB,
        status: "job_scheduled",
        amountCents: 45_000,
      });
      await payOrder(tx, owner, w.installerB, second.jobId, second.orderId);
      const list = await payoutsOf(tx, w.installerB);
      expect(list.map((p) => [p.status, p.amount_cents])).toEqual([
        ["paid", "18000"],
        ["due", "18000"],
      ]);
      expect(list[1]!.period_start > list[0]!.period_start).toBe(true);

      const [empty] = await rows<{ id: string }>(
        tx,
        sql`insert into payouts (user_id, period_start, period_end, due_on, amount_cents)
            values (${w.installerA}, '2026-01-01', '2026-01-31', '2026-02-05', 0) returning id`,
      );
      expect(
        await code(
          as(tx, owner, "owner", (inner, audit) =>
            payInstallerPayout(inner, audit, owner, {
              payoutId: empty!.id,
              expectedAmountCents: 0,
              method: "pix",
              paidOn: today(),
            }),
          ),
        ),
      ).toBe("NOTHING_TO_PAY");
      await tx.execute(sql`set constraints all immediate`);
    });
  });
});
