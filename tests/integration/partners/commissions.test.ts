import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ManualPaymentDraft } from "@/features/finance/manual-payment";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { rowScopeOf, setRowScope, systemScope } from "@/server/access/rows";
import { systemContext } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { moveOrder } from "@/server/orders/moves";
import { bookPix } from "@/server/payments/booking";
import { recordManualPayment } from "@/server/payments/manual";
import {
  accruePartnerCommission,
  cancelPartnerCommission,
  CommissionError,
  correctPartnerCommission,
  payPartnerCommissions,
  undoPartnerPayout,
} from "@/server/partners/commissions";
import { setPartnerTerms } from "@/server/partners/terms";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, readyToFinish, run, type World } from "../installer/world";

// B-42 on a real PostgreSQL, as the app role with row-level security: an order
// of a client brought by a partner with terms earns that partner a commission
// when it is paid (in the paying transaction, once); the owner pays it with one
// ledger expense or cancels it with a reason; partner terms are the owner's,
// checked by the app and again by the database. Every write is journalled.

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
    if (error instanceof CommissionError) return error.code;
    throw error;
  }
};

const bank = () => new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });

/** A partner with 10 % since 01/01/2026 who brought the client of `orderId`. */
async function partnerOf(
  tx: DbExecutor,
  orderId: string,
  patch: { status?: string; bp?: number; since?: string | null } = {},
) {
  const [partner] = await rows<{ id: string }>(
    tx,
    sql`insert into partners (name, type, status, commission_bp, b2b_prices, contract_since)
        values ('Estúdio Teste', 'designer', ${patch.status ?? "active"}::partner_status, ${patch.bp ?? 1000}, true,
                ${patch.since === undefined ? "2026-01-01" : patch.since})
        returning id`,
  );
  await rows(
    tx,
    sql`update clients set partner_id = ${partner!.id} where id = (select client_id from orders where id = ${orderId})`,
  );
  return partner!.id;
}

/** Finishes job A (a QR for the whole R$ 450,00) and records it paid by transfer. */
async function payOrderA(tx: DbExecutor, w: World, owner: string) {
  const pix = bank();
  await readyToFinish(tx, w.installerA, w.jobA);
  await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
  const draft: ManualPaymentDraft = {
    method: "transfer",
    amount: "450",
    date: localDate(new Date()),
    note: "",
  };
  return withAudit(
    tx,
    { actorType: "user", actorId: owner, actorRole: "owner", channel: "web" },
    (inner, audit) =>
      recordManualPayment(inner, audit, pix, owner, { orderId: w.orderA, draft, expectedDueCents: 45_000 }),
  );
}

const commissionsOf = (tx: DbExecutor, orderId: string) =>
  rows<{
    id: string;
    partner_id: string;
    base_cents: string;
    rate_bp: number;
    amount_cents: string;
    status: string;
    ledger_entry_id: string | null;
    method: string | null;
  }>(
    tx,
    sql`select id, partner_id, base_cents, rate_bp, amount_cents, status, ledger_entry_id, method
        from partner_commissions where order_id = ${orderId} order by created_at`,
  );

describe("partner commissions (B-42)", () => {
  it("a paid partner order accrues the commission once, and the owner pays it with one ledger expense", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const partner = await partnerOf(tx, w.orderA);

      const paid = await payOrderA(tx, w, owner);
      expect(paid.orderStatus).toBe("paid");
      expect(paid.paid?.commission).toMatchObject({ accrued: true, amountCents: 4_500 });
      const [accrued] = await commissionsOf(tx, w.orderA);
      expect(accrued).toMatchObject({
        partner_id: partner,
        rate_bp: 1000,
        status: "accrued",
        ledger_entry_id: null,
      });
      expect(Number(accrued!.base_cents)).toBe(45_000);
      expect(Number(accrued!.amount_cents)).toBe(4_500);

      // A second run (a replayed webhook) accrues nothing new.
      const order = (
        await rows<{ id: string; number: number; final_amount_cents: string; paid_at: Date }>(
          tx,
          sql`select id, number, final_amount_cents, paid_at from orders where id = ${w.orderA}`,
        )
      )[0]!;
      const again = await withAudit(
        tx,
        { actorType: "system", actorId: null, channel: "schedule" },
        async (inner, audit) => {
          await setRowScope(inner, systemScope);
          const outcome = await accruePartnerCommission(inner, audit, {
            id: order.id,
            number: order.number,
            finalAmountCents: Number(order.final_amount_cents),
            paidAt: new Date(order.paid_at),
          });
          audit.record({ section: "partners", action: "update", entityType: "test", summaryRu: "повтор" });
          return outcome;
        },
      );
      expect(again).toEqual({ accrued: false, reason: "already_accrued" });
      expect(await commissionsOf(tx, w.orderA)).toHaveLength(1);

      // A total other than the one shown is refused; the right one pays.
      const today = localDate(new Date());
      const request = {
        partnerId: partner,
        commissionIds: [accrued!.id],
        expectedTotalCents: 4_000,
        method: "pix",
        paidOn: today,
      };
      expect(await code(as(tx, owner, "owner", (i, a) => payPartnerCommissions(i, a, owner, request)))).toBe(
        "STALE",
      );
      const payout = await as(tx, owner, "owner", (i, a) =>
        payPartnerCommissions(i, a, owner, { ...request, expectedTotalCents: 4_500 }),
      );
      expect(payout).toMatchObject({ totalCents: 4_500, count: 1 });
      const [after] = await commissionsOf(tx, w.orderA);
      expect(after).toMatchObject({ status: "paid", method: "pix", ledger_entry_id: payout.ledgerEntryId });
      const [entry] = await rows<{
        type: string;
        category: string;
        amount_cents: string;
        date: string;
        method: string;
        description: string;
      }>(
        tx,
        sql`select type, category, amount_cents, to_char(date, 'YYYY-MM-DD') as date, method, description
            from ledger_entries where id = ${payout.ledgerEntryId}`,
      );
      expect(entry).toMatchObject({ type: "expense", category: "payouts", date: today, method: "pix" });
      expect(Number(entry!.amount_cents)).toBe(4_500);
      expect(entry!.description).toMatch(/^Комиссия партнёру «Estúdio Teste»: #\d{4}$/);

      // Paid once: paying or cancelling it again is refused.
      expect(
        await code(
          as(tx, owner, "owner", (i, a) =>
            payPartnerCommissions(i, a, owner, { ...request, expectedTotalCents: 4_500 }),
          ),
        ),
      ).toBe("NOT_ACCRUED");
      expect(
        await code(
          as(tx, owner, "owner", (i, a) =>
            cancelPartnerCommission(i, a, owner, {
              commissionId: accrued!.id,
              reason: "Devolução ao cliente",
            }),
          ),
        ),
      ).toBe("NOT_ACCRUED");

      const journal = await rows<{
        section: string;
        action: string;
        entity_type: string;
        summary_ru: string;
      }>(
        tx,
        sql`select section, action, entity_type, summary_ru from audit_events
            where entity_id in (${accrued!.id}, ${partner}, ${payout.ledgerEntryId}) order by seq`,
      );
      expect(journal.map((j) => `${j.section}/${j.action}/${j.entity_type}`)).toEqual([
        "partners/create/partner_commission",
        "partners/update/partner",
        "finance/create/ledger_entry",
      ]);
      expect(journal[0]!.summary_ru).toMatch(
        /^Комиссия партнёру «Estúdio Teste» за заказ #\d{4}: R\$ 45,00 \(10% от R\$ 450,00\)$/,
      );
      expect(journal[1]!.summary_ru).toMatch(
        /^Выплачена комиссия партнёру «Estúdio Teste»: R\$ 45,00 за #\d{4} \(Pix, \d{2}\.\d{2}\.\d{4}\)$/,
      );
    });
  });

  it("accrues nothing without an active partner, terms on the paid day or a rate above 0", async () => {
    for (const [patch, reason] of [
      [{ status: "paused" }, "not_active"],
      [{ since: null }, "no_terms"],
      [{ since: "2099-01-01" }, "terms_later"],
      [{ bp: 0 }, "zero_rate"],
    ] as const) {
      await inWorld(async (tx, w) => {
        const owner = await personOf(tx, "owner");
        await partnerOf(tx, w.orderA, patch);
        const paid = await payOrderA(tx, w, owner);
        expect(paid.orderStatus).toBe("paid");
        expect(paid.paid?.commission).toEqual({ accrued: false, reason });
        expect(await commissionsOf(tx, w.orderA)).toEqual([]);
        // The reason is journalled on the order, so the owner can see why nothing was accrued.
        const notes = await rows<{ section: string; action: string; summary_ru: string }>(
          tx,
          sql`select section, action, summary_ru from audit_events
              where entity_type = 'order' and entity_id = ${w.orderA} and section = 'partners'`,
        );
        expect(notes).toHaveLength(1);
        expect(notes[0]).toMatchObject({ section: "partners", action: "update" });
        expect(notes[0]!.summary_ru).toMatch(
          /^Заказ #\d{4} оплачен, комиссия партнёру «Estúdio Teste» не начислена: /,
        );
      });
    }
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      await rows(
        tx,
        sql`update clients set partner_id = null where id = (select client_id from orders where id = ${w.orderA})`,
      );
      const paid = await payOrderA(tx, w, owner);
      expect(paid.paid?.commission).toEqual({ accrued: false, reason: "no_partner" });
      // No partner, nothing to explain: no journal line.
      expect(
        await rows(
          tx,
          sql`select 1 from audit_events where entity_id = ${w.orderA} and section = 'partners'`,
        ),
      ).toEqual([]);
    });
  });

  it("the owner cancels an accrued commission with a reason; a manager can neither pay nor cancel", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const partner = await partnerOf(tx, w.orderA, { bp: 755 });
      await payOrderA(tx, w, owner);
      const [accrued] = await commissionsOf(tx, w.orderA);
      // 7,55 % of R$ 450,00 = R$ 33,975 → R$ 33,98 (half away from zero, once).
      expect(Number(accrued!.amount_cents)).toBe(3_398);

      expect(
        await code(
          as(tx, manager, "manager", (i, a) =>
            payPartnerCommissions(i, a, manager, {
              partnerId: partner,
              commissionIds: [accrued!.id],
              expectedTotalCents: 3_398,
              method: "pix",
              paidOn: localDate(new Date()),
            }),
          ),
        ),
      ).toBe("FORBIDDEN");
      expect(
        await code(
          as(tx, manager, "manager", (i, a) =>
            cancelPartnerCommission(i, a, manager, {
              commissionId: accrued!.id,
              reason: "Devolução ao cliente",
            }),
          ),
        ),
      ).toBe("FORBIDDEN");
      expect(
        await code(
          as(tx, owner, "owner", (i, a) =>
            cancelPartnerCommission(i, a, owner, { commissionId: accrued!.id, reason: "ok" }),
          ),
        ),
      ).toBe("INVALID");
      for (const bad of [
        { paidOn: "2099-01-01" },
        { paidOn: "2026-02-30" },
        { method: "boleto" },
        { commissionIds: [] as string[] },
      ])
        expect(
          await code(
            as(tx, owner, "owner", (i, a) =>
              payPartnerCommissions(i, a, owner, {
                partnerId: partner,
                commissionIds: [accrued!.id],
                expectedTotalCents: 3_398,
                method: "pix",
                paidOn: localDate(new Date()),
                ...bad,
              }),
            ),
          ),
        ).toBe("INVALID");

      await as(tx, owner, "owner", (i, a) =>
        cancelPartnerCommission(i, a, owner, {
          commissionId: accrued!.id,
          reason: "  Pedido devolvido  ao cliente ",
        }),
      );
      expect((await commissionsOf(tx, w.orderA))[0]).toMatchObject({
        status: "cancelled",
        ledger_entry_id: null,
      });
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${accrued!.id} order by seq desc limit 1`,
      );
      expect(entry!.summary_ru).toMatch(
        /^Комиссия партнёру «Estúdio Teste» за заказ #\d{4} \(R\$ 33,98\) отменена: Pedido devolvido ao cliente$/,
      );
      const ledger = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from ledger_entries where description like 'Комиссия партнёру%'`,
      );
      expect(ledger).toEqual([{ n: 0 }]);
    });
  });

  it("partner terms are the owner's: set and journalled by the owner, refused to a manager by the app and the database", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const partner = await partnerOf(tx, w.orderA);

      const changed = await as(tx, owner, "owner", (i, a) =>
        setPartnerTerms(i, a, owner, partner, { commissionBp: 1250, b2bPrices: false, since: "2026-12-01" }),
      );
      expect(changed).toEqual({ changed: true });
      const [entry] = await rows<{ summary_ru: string; diff: Record<string, unknown> }>(
        tx,
        sql`select summary_ru, diff from audit_events where entity_id = ${partner} order by seq desc limit 1`,
      );
      expect(entry!.summary_ru).toBe(
        "Условия партнёра «Estúdio Teste»: 10%, цены B2B, с 01.01.2026 → 12,5%, базовые цены, с 01.12.2026",
      );
      expect(Object.keys(entry!.diff).sort()).toEqual(["b2bPrices", "commissionBp", "since"]);

      expect(
        await code(
          as(tx, manager, "manager", (i, a) =>
            setPartnerTerms(i, a, manager, partner, {
              commissionBp: 5000,
              b2bPrices: true,
              since: "2026-12-01",
            }),
          ),
        ),
      ).toBe("FORBIDDEN");
      for (const bad of [
        { commissionBp: 5001, b2bPrices: false, since: "2026-12-01" },
        { commissionBp: 1000, b2bPrices: false, since: "2099-12-01" },
      ])
        expect(await code(as(tx, owner, "owner", (i, a) => setPartnerTerms(i, a, owner, partner, bad)))).toBe(
          "INVALID",
        );

      // The database refuses a manager's session too, whatever the app does.
      await tx.execute(sql`savepoint terms`);
      const manager_ = await personOf(tx, "manager");
      await setRowScope(tx, rowScopeOf({ role: "manager", personId: manager_ }));
      await expect(
        tx.execute(sql`update partners set commission_bp = 5000 where id = ${partner}`),
      ).rejects.toThrow();
      await tx.execute(sql`rollback to savepoint terms`);
      await setRowScope(tx, rowScopeOf({ role: "manager", personId: manager_ }));
      // Contact details stay the manager's to change.
      await tx.execute(sql`update partners set contact_name = 'Ana Souza' where id = ${partner}`);
      const [now] = await rows<{ commission_bp: number; contact_name: string }>(
        tx,
        sql`select commission_bp, contact_name from partners where id = ${partner}`,
      );
      expect(now).toEqual({ commission_bp: 1250, contact_name: "Ana Souza" });
    });
  });

  it("a Pix for a partner's client accrues in the booking transaction; the bank's replay accrues nothing new", async () => {
    await inWorld(async (tx, w) => {
      const partner = await partnerOf(tx, w.orderB);
      const pix = bank();
      await readyToFinish(tx, w.installerB, w.jobB);
      await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
      const [charge] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${w.orderB} and status = 'active'`,
      );
      const { pix: received } = pix.simulatePayment({ txid: charge!.txid, payerName: "Joana Silva" });
      const webhook = { provider: "mock", source: "webhook" } as const;

      const booked = await bookPix(tx, systemContext("webhook"), received, webhook);
      expect(booked).toMatchObject({ kind: "booked", orderStatus: "paid" });
      if (booked.kind !== "booked") throw new Error("not booked");
      expect(booked.paid?.commission).toMatchObject({ accrued: true, amountCents: 4_500 });
      const [accrued] = await commissionsOf(tx, w.orderB);
      expect(accrued).toMatchObject({ partner_id: partner, status: "accrued" });

      const again = await bookPix(tx, systemContext("webhook"), received, webhook);
      expect(again).toMatchObject({ kind: "duplicate" });
      expect(await commissionsOf(tx, w.orderB)).toHaveLength(1);
    });
  });

  it("a partial Pix accrues nothing; the rest, recorded by hand, pays the order and accrues on the whole amount, once", async () => {
    await inWorld(async (tx, w) => {
      await partnerOf(tx, w.orderB);
      const pix = bank();
      await readyToFinish(tx, w.installerB, w.jobB);
      await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
      const charge = async () =>
        (
          await rows<{ txid: string }>(
            tx,
            sql`select txid from pix_charges where order_id = ${w.orderB} and status = 'active'`,
          )
        )[0]!.txid;
      const webhook = { provider: "mock", source: "webhook" } as const;

      const first = pix.simulatePayment({ txid: await charge(), amountCents: 20_000 }).pix;
      const part = await bookPix(tx, systemContext("webhook"), first, webhook);
      expect(part).toMatchObject({ kind: "booked", orderStatus: "partially_paid", paid: null });
      expect(await commissionsOf(tx, w.orderB)).toEqual([]);
      expect(
        await rows(
          tx,
          sql`select 1 from audit_events where entity_id = ${w.orderB} and section = 'partners'`,
        ),
      ).toEqual([]);

      // The QR closes with the partial Pix; the owner records the rest received by transfer.
      const owner = await personOf(tx, "owner");
      const rest = await withAudit(
        tx,
        { actorType: "user", actorId: owner, actorRole: "owner", channel: "web" },
        (inner, audit) =>
          recordManualPayment(inner, audit, pix, owner, {
            orderId: w.orderB,
            draft: { method: "transfer", amount: "250", date: localDate(new Date()), note: "" },
            expectedDueCents: 25_000,
          }),
      );
      expect(rest.orderStatus).toBe("paid");
      const commissions = await commissionsOf(tx, w.orderB);
      expect(commissions).toHaveLength(1);
      expect(Number(commissions[0]!.base_cents)).toBe(45_000);
      expect(Number(commissions[0]!.amount_cents)).toBe(4_500);
    });
  });

  it("the owner undoes a payout with a reason: the commissions are due again and the expense is deleted, once", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const partner = await partnerOf(tx, w.orderA);
      await payOrderA(tx, w, owner);
      const [accrued] = await commissionsOf(tx, w.orderA);
      const today = localDate(new Date());
      const payout = await as(tx, owner, "owner", (i, a) =>
        payPartnerCommissions(i, a, owner, {
          partnerId: partner,
          commissionIds: [accrued!.id],
          expectedTotalCents: 4_500,
          method: "pix",
          paidOn: today,
        }),
      );
      const undo = { ledgerEntryId: payout.ledgerEntryId, reason: "Pix devolvido pelo banco" };

      expect(await code(as(tx, manager, "manager", (i, a) => undoPartnerPayout(i, a, manager, undo)))).toBe(
        "FORBIDDEN",
      );
      expect(
        await code(
          as(tx, owner, "owner", (i, a) => undoPartnerPayout(i, a, owner, { ...undo, reason: "erro" })),
        ),
      ).toBe("INVALID");

      expect(await as(tx, owner, "owner", (i, a) => undoPartnerPayout(i, a, owner, undo))).toEqual({
        count: 1,
        totalCents: 4_500,
      });
      expect((await commissionsOf(tx, w.orderA))[0]).toMatchObject({
        status: "accrued",
        ledger_entry_id: null,
        method: null,
      });
      const [entry] = await rows<{ deleted: boolean }>(
        tx,
        sql`select deleted_at is not null as deleted from ledger_entries where id = ${payout.ledgerEntryId}`,
      );
      expect(entry).toEqual({ deleted: true });
      const journal = await rows<{ section: string; action: string; summary_ru: string }>(
        tx,
        sql`select section, action, summary_ru from audit_events
            where entity_id in (${partner}, ${payout.ledgerEntryId}) order by seq desc limit 2`,
      );
      expect(journal.map((j) => `${j.section}/${j.action}`).sort()).toEqual([
        "finance/delete",
        "partners/update",
      ]);
      expect(journal.find((j) => j.section === "partners")!.summary_ru).toMatch(
        /^Выплата комиссии партнёру «Estúdio Teste» отменена: R\$ 45,00 за #\d{4}; причина: Pix devolvido pelo banco$/,
      );

      // Undone once: a second undo is refused, and the commission can be paid again.
      expect(await code(as(tx, owner, "owner", (i, a) => undoPartnerPayout(i, a, owner, undo)))).toBe(
        "NOT_ACCRUED",
      );
      const again = await as(tx, owner, "owner", (i, a) =>
        payPartnerCommissions(i, a, owner, {
          partnerId: partner,
          commissionIds: [accrued!.id],
          expectedTotalCents: 4_500,
          method: "transfer",
          paidOn: today,
        }),
      );
      expect(again.ledgerEntryId).not.toBe(payout.ledgerEntryId);
      expect((await commissionsOf(tx, w.orderA))[0]).toMatchObject({ status: "paid", method: "transfer" });
    });
  });

  it("counts on the money received: a hand-marked paid order with less received earns a share of what came in, an overpayment nothing extra", async () => {
    // The owner's decision (21/12/2026): the commission is a share of the money the order received.
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      await partnerOf(tx, w.orderA);
      const pix = bank();
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      const ownerCtx = { actorType: "user", actorId: owner, actorRole: "owner", channel: "web" } as const;
      // R$ 200,00 of R$ 450,00 received by transfer, then the owner marks the order paid by hand.
      const part = await withAudit(tx, ownerCtx, (inner, audit) =>
        recordManualPayment(inner, audit, pix, owner, {
          orderId: w.orderA,
          draft: { method: "transfer", amount: "200", date: localDate(new Date()), note: "" },
          expectedDueCents: 45_000,
        }),
      );
      expect(part.orderStatus).toBe("partially_paid");
      expect(await commissionsOf(tx, w.orderA)).toEqual([]);
      const [order] = await rows<{ number: number }>(
        tx,
        sql`select number from orders where id = ${w.orderA}`,
      );
      const label = `#${String(order!.number).padStart(4, "0")}`;
      const moved = await withAudit(tx, ownerCtx, (inner, audit) =>
        moveOrder(inner, audit, pix, owner, {
          orderNumber: label,
          draft: { from: "job_scheduled", to: "paid", overrideReason: "Cliente pagou o resto em dinheiro" },
        }),
      );
      expect(moved).toMatchObject({ overridden: true });
      expect(moved.paid?.commission).toMatchObject({ accrued: true, amountCents: 2_000 });
      const [accrued] = await commissionsOf(tx, w.orderA);
      expect(Number(accrued!.base_cents)).toBe(20_000);
      expect(Number(accrued!.amount_cents)).toBe(2_000);
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${accrued!.id} order by seq limit 1`,
      );
      expect(entry!.summary_ru).toMatch(
        /^Комиссия партнёру «Estúdio Teste» за заказ #\d{4}: R\$ 20,00 \(10% от полученных R\$ 200,00 из R\$ 450,00\)$/,
      );
      await tx.execute(sql`set constraints all immediate`);
    });

    // Marked paid with nothing received: nothing accrued, and the journal says why.
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      await partnerOf(tx, w.orderA);
      const pix = bank();
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
      const [order] = await rows<{ number: number }>(
        tx,
        sql`select number from orders where id = ${w.orderA}`,
      );
      const moved = await withAudit(
        tx,
        { actorType: "user", actorId: owner, actorRole: "owner", channel: "web" },
        (inner, audit) =>
          moveOrder(inner, audit, pix, owner, {
            orderNumber: `#${String(order!.number).padStart(4, "0")}`,
            draft: { from: "job_scheduled", to: "paid", overrideReason: "Pagamento conferido depois" },
          }),
      );
      expect(moved.paid?.commission).toEqual({ accrued: false, reason: "not_received" });
      expect(await commissionsOf(tx, w.orderA)).toEqual([]);
      const [note] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${w.orderA} and section = 'partners'`,
      );
      expect(note!.summary_ru).toMatch(
        /не начислена: по заказу не получено ни одного подтверждённого платежа$/,
      );
      await tx.execute(sql`set constraints all immediate`);
    });

    // A Pix of R$ 500,00 on a R$ 450,00 order: the commission counts the order's amount only.
    await inWorld(async (tx, w) => {
      await partnerOf(tx, w.orderB);
      const pix = bank();
      await readyToFinish(tx, w.installerB, w.jobB);
      await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
      const [charge] = await rows<{ txid: string }>(
        tx,
        sql`select txid from pix_charges where order_id = ${w.orderB} and status = 'active'`,
      );
      const received = pix.simulatePayment({ txid: charge!.txid, amountCents: 50_000 }).pix;
      const booked = await bookPix(tx, systemContext("webhook"), received, {
        provider: "mock",
        source: "webhook",
      });
      expect(booked).toMatchObject({ kind: "booked", orderStatus: "paid" });
      const [accrued] = await commissionsOf(tx, w.orderB);
      expect(Number(accrued!.base_cents)).toBe(45_000);
      expect(Number(accrued!.amount_cents)).toBe(4_500);
    });
  });

  it("the owner corrects a commission with a reason, before and after a payout, never rewriting a paid row", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const partner = await partnerOf(tx, w.orderA);
      await payOrderA(tx, w, owner);
      const [accrual] = await commissionsOf(tx, w.orderA);
      // The order's live total, as the screen shows it.
      const shown = async () =>
        Number(
          (
            await rows<{ total: string }>(
              tx,
              sql`select coalesce(sum(amount_cents), 0)::text as total from partner_commissions
                  where order_id = ${w.orderA} and status <> 'cancelled'`,
            )
          )[0]!.total,
        );
      const correct = async (
        amountCents: number,
        reason = "Acordo com o parceiro",
        actor = owner,
        seen?: number,
      ) => {
        const expectedOrderTotalCents = seen ?? (await shown());
        return as(tx, actor, actor === owner ? "owner" : "manager", (i, a) =>
          correctPartnerCommission(i, a, actor, {
            commissionId: accrual!.id,
            amountCents,
            reason,
            expectedOrderTotalCents,
          }),
        );
      };
      // A page that showed another total (a second tap, a change on another device) is refused.
      expect(await code(correct(1_000, "Acordo com o parceiro", owner, 9_999))).toBe("STALE");

      expect(await code(correct(1_000, "Acordo", manager))).toBe("FORBIDDEN");
      expect(await code(correct(0))).toBe("INVALID");
      expect(await code(correct(1_000, "ok"))).toBe("INVALID");
      // R$ 45,00 accrued: a correction may not take the order below zero.
      expect(await code(correct(-4_501))).toBe("INVALID");

      // Before the payout: +R$ 10,00 and −R$ 5,00, each its own row.
      expect(await correct(1_000)).toMatchObject({ orderTotalCents: 5_500 });
      expect(await correct(-500, "Desconto combinado")).toMatchObject({ orderTotalCents: 5_000 });
      const rowsBefore = await rows<{
        id: string;
        kind: string;
        amount_cents: string;
        status: string;
        reason: string | null;
      }>(
        tx,
        sql`select id, kind, amount_cents, status, reason from partner_commissions where order_id = ${w.orderA} order by created_at, amount_cents desc`,
      );
      expect(rowsBefore.map((r) => [r.kind, Number(r.amount_cents), r.status])).toEqual([
        ["accrual", 4_500, "accrued"],
        ["correction", 1_000, "accrued"],
        ["correction", -500, "accrued"],
      ]);
      const [journal] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${rowsBefore[2]!.id}`,
      );
      expect(journal!.summary_ru).toMatch(
        /^Корректировка комиссии партнёру «Estúdio Teste» за заказ #\d{4}: −R\$ 5,00, итого по заказу R\$ 50,00; причина: Desconto combinado$/,
      );

      // The accrual cannot be cancelled while corrections count; a cancel may not leave it negative.
      expect(
        await code(
          as(tx, owner, "owner", (i, a) =>
            cancelPartnerCommission(i, a, owner, { commissionId: accrual!.id, reason: "Pedido devolvido" }),
          ),
        ),
      ).toBe("INVALID");

      // One payout pays the net R$ 50,00, naming the order once.
      const payout = await as(tx, owner, "owner", (i, a) =>
        payPartnerCommissions(i, a, owner, {
          partnerId: partner,
          commissionIds: rowsBefore.map((r) => r.id),
          expectedTotalCents: 5_000,
          method: "pix",
          paidOn: localDate(new Date()),
        }),
      );
      expect(payout).toMatchObject({ totalCents: 5_000, count: 3 });
      const [entry] = await rows<{ amount_cents: string; description: string }>(
        tx,
        sql`select amount_cents, description from ledger_entries where id = ${payout.ledgerEntryId}`,
      );
      expect(Number(entry!.amount_cents)).toBe(5_000);
      expect(entry!.description).toMatch(/^Комиссия партнёру «Estúdio Teste»: #\d{4}$/);

      // After the payout: a correction is a new accrued row; the paid ones stay as they are.
      expect(await correct(-2_000, "Cliente devolveu uma persiana")).toMatchObject({
        orderTotalCents: 3_000,
      });
      const after = await rows<{ kind: string; amount_cents: string; status: string }>(
        tx,
        sql`select kind, amount_cents, status from partner_commissions where order_id = ${w.orderA} order by created_at, amount_cents desc`,
      );
      expect(after.map((r) => [r.kind, Number(r.amount_cents), r.status])).toEqual([
        ["accrual", 4_500, "paid"],
        ["correction", 1_000, "paid"],
        ["correction", -500, "paid"],
        ["correction", -2_000, "accrued"],
      ]);
      // A negative balance alone is not paid out: it waits to be netted against a later commission.
      const [owed] = await rows<{ id: string }>(
        tx,
        sql`select id from partner_commissions where order_id = ${w.orderA} and status = 'accrued'`,
      );
      expect(
        await code(
          as(tx, owner, "owner", (i, a) =>
            payPartnerCommissions(i, a, owner, {
              partnerId: partner,
              commissionIds: [owed!.id],
              expectedTotalCents: 0,
              method: "pix",
              paidOn: localDate(new Date()),
            }),
          ),
        ),
      ).toBe("STALE");
      // The correction itself can be cancelled with a reason.
      await as(tx, owner, "owner", (i, a) =>
        cancelPartnerCommission(i, a, owner, { commissionId: owed!.id, reason: "Lançado por engano" }),
      );
      const [cancelled] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${owed!.id} order by seq desc limit 1`,
      );
      expect(cancelled!.summary_ru).toMatch(
        /^Корректировка комиссии партнёру «Estúdio Teste» за заказ #\d{4} \(−R\$ 20,00\) отменена: Lançado por engano$/,
      );
    });
  });
});
