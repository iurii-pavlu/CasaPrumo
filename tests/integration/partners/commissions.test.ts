import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ManualPaymentDraft } from "@/features/finance/manual-payment";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { rowScopeOf, setRowScope, systemScope } from "@/server/access/rows";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { recordManualPayment } from "@/server/payments/manual";
import {
  accruePartnerCommission,
  cancelPartnerCommission,
  CommissionError,
  payPartnerCommissions,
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
});
