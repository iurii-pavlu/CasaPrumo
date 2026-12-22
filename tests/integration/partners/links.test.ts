import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ManualPaymentDraft } from "@/features/finance/manual-payment";
import type { NewPartnerForm } from "@/features/partners/logic";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { recordManualPayment } from "@/server/payments/manual";
import { CommissionError } from "@/server/partners/commissions";
import { setClientPartner, setPartnerStatus } from "@/server/partners/links";
import { createPartner } from "@/server/partners/partners";
import { setPartnerTerms } from "@/server/partners/terms";
import { payPartnerCommissions } from "@/server/partners/commissions";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, readyToFinish, run, type World } from "../installer/world";

// B-42c on a real PostgreSQL, as the app role with row-level security: a
// partner's status and which partner a client came from are the owner's
// (they decide who earns a commission), journalled, and refused to a
// manager by the app and again by the database.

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

/** The database's own refusal message (drizzle wraps it as the cause). */
const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    return String((error as { cause?: { message?: string } }).cause?.message ?? error);
  }
};

const newPartner = async (tx: DbExecutor, name: string, status = "active") =>
  (
    await rows<{ id: string }>(
      tx,
      sql`insert into partners (name, type, status, commission_bp, b2b_prices, contract_since)
          values (${name}, 'designer', ${status}::partner_status, 1000, true, '2026-01-01') returning id`,
    )
  )[0]!.id;

const clientOf = async (tx: DbExecutor, orderId: string) =>
  (await rows<{ id: string }>(tx, sql`select client_id as id from orders where id = ${orderId}`))[0]!.id;

/** Finishes job A and records the whole R$ 450,00 by transfer: the order is paid. */
async function payOrderA(tx: DbExecutor, w: World, owner: string) {
  const pix = new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
  await readyToFinish(tx, w.installerA, w.jobA);
  await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, pix);
  const draft: ManualPaymentDraft = {
    method: "transfer",
    amount: "450",
    date: localDate(new Date()),
    note: "",
  };
  return as(tx, owner, "owner", (inner, audit) =>
    recordManualPayment(inner, audit, pix, owner, { orderId: w.orderA, draft, expectedDueCents: 45_000 }),
  );
}

describe("partner status and client links (B-42c)", () => {
  it("the owner pauses and activates a partner, journalled; a manager is refused by the app and the database", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const partner = await newPartner(tx, "Estúdio Status");

      expect(
        await as(tx, owner, "owner", (i, a) => setPartnerStatus(i, a, owner, partner, "paused")),
      ).toEqual({ changed: true });
      expect(
        await as(tx, owner, "owner", async (i, a) => {
          const result = await setPartnerStatus(i, a, owner, partner, "paused");
          a.record({ section: "partners", action: "update", entityType: "test", summaryRu: "повтор" });
          return result;
        }),
      ).toEqual({ changed: false });
      expect(
        await code(as(tx, owner, "owner", (i, a) => setPartnerStatus(i, a, owner, partner, "gone"))),
      ).toBe("INVALID");
      expect(
        await code(as(tx, manager, "manager", (i, a) => setPartnerStatus(i, a, manager, partner, "active"))),
      ).toBe("FORBIDDEN");
      const journal = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${partner} order by seq`,
      );
      expect(journal.map((j) => j.summary_ru)).toEqual([
        "Статус партнёра «Estúdio Status»: активный → на паузе",
      ]);

      // The database refuses a manager's session whatever the app does: status, and a new active partner.
      await tx.execute(sql`savepoint status`);
      await setRowScope(tx, rowScopeOf({ role: "manager", personId: manager }));
      expect(
        await refusal(tx.execute(sql`update partners set status = 'active' where id = ${partner}`)),
      ).toMatch(/owner only/);
      await tx.execute(sql`rollback to savepoint status`);
      await tx.execute(sql`savepoint insert_active`);
      await setRowScope(tx, rowScopeOf({ role: "manager", personId: manager }));
      expect(
        await refusal(
          tx.execute(sql`insert into partners (name, type, status) values ('Atalho', 'architect', 'active')`),
        ),
      ).toMatch(/prospect/);
      await tx.execute(sql`rollback to savepoint insert_active`);
    });
  });

  it("the owner links, moves and unlinks a client; the next paid order earns the partner it belongs to then", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const first = await newPartner(tx, "Estúdio Um");
      const second = await newPartner(tx, "Estúdio Dois");
      const client = await clientOf(tx, w.orderA);
      await rows(tx, sql`update clients set partner_id = null where id = ${client}`);

      const link = (
        partnerId: string | null,
        expected: string | null,
        actor = owner,
        role: "owner" | "manager" = "owner",
      ) => as(tx, actor, role, (i, a) => setClientPartner(i, a, actor, client, partnerId, expected));
      expect(await link(first, null)).toEqual({ changed: true });
      expect(await link(second, first)).toEqual({ changed: true });
      expect(await code(link(first, second, manager, "manager"))).toBe("FORBIDDEN");
      expect(await code(link("00000000-0000-4000-8000-000000000000", second))).toBe("NOT_FOUND");
      // A page loaded before the move still shows Estúdio Um: its «Отвязать» or «Привязать» is refused.
      expect(await code(link(null, first))).toBe("STALE");
      expect(await code(link(first, null))).toBe("STALE");
      const [still] = await rows<{ partner_id: string }>(
        tx,
        sql`select partner_id from clients where id = ${client}`,
      );
      expect(still!.partner_id).toBe(second);
      const journal = await rows<{ summary_ru: string; section: string }>(
        tx,
        sql`select summary_ru, section from audit_events where entity_type = 'client' and entity_id = ${client}
              and section = 'partners' order by seq`,
      );
      expect(journal.map((j) => j.summary_ru)).toEqual([
        "Клиент привязан к партнёру «Estúdio Um»",
        "Клиент перенесён от партнёра «Estúdio Um» к партнёру «Estúdio Dois»",
      ]);

      // The database refuses a manager's session.
      await tx.execute(sql`savepoint link`);
      await setRowScope(tx, rowScopeOf({ role: "manager", personId: manager }));
      expect(
        await refusal(tx.execute(sql`update clients set partner_id = ${first} where id = ${client}`)),
      ).toMatch(/owner only/);
      await tx.execute(sql`rollback to savepoint link`);

      // Paid now: the commission goes to the partner the client belongs to, Estúdio Dois.
      const paid = await payOrderA(tx, w, owner);
      expect(paid.paid?.commission).toMatchObject({ accrued: true, amountCents: 4_500 });
      const [commission] = await rows<{ partner_id: string }>(
        tx,
        sql`select partner_id from partner_commissions where order_id = ${w.orderA}`,
      );
      expect(commission!.partner_id).toBe(second);

      // Unlinked later: the accrued commission stays with its partner.
      expect(await link(null, second)).toEqual({ changed: true });
      const [after] = await rows<{ partner_id: string; status: string }>(
        tx,
        sql`select partner_id, status from partner_commissions where order_id = ${w.orderA}`,
      );
      expect(after).toEqual({ partner_id: second, status: "accrued" });
      const [last] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${client} and section = 'partners' order by seq desc limit 1`,
      );
      expect(last!.summary_ru).toBe("Клиент отвязан от партнёра «Estúdio Dois»");
    });
  });

  it("the owner's whole path through the services: a new partner earns once active, and nothing while paused", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const [city] = await rows<{ slug: string }>(
        tx,
        sql`select c.slug from cities c join orders o on o.city_id = c.id where o.id = ${w.orderA}`,
      );
      const { id: partner } = await as(tx, owner, "owner", (i, a) =>
        createPartner(i, a, owner, {
          name: "Estúdio Novo",
          type: "designer",
          cityId: city!.slug as NewPartnerForm["cityId"],
          contactName: "Bia Lima",
          phone: "(47) 99000-0142",
          commission: "",
          note: "",
        }),
      );
      const [made] = await rows<{ status: string }>(
        tx,
        sql`select status from partners where id = ${partner}`,
      );
      expect(made!.status).toBe("prospect");
      await as(tx, owner, "owner", (i, a) =>
        setPartnerTerms(i, a, owner, partner, { commissionBp: 1000, b2bPrices: false, since: "2026-01-01" }),
      );
      await as(tx, owner, "owner", (i, a) => setPartnerStatus(i, a, owner, partner, "active"));
      const clientA = await clientOf(tx, w.orderA);
      const clientB = await clientOf(tx, w.orderB);
      for (const client of new Set([clientA, clientB])) {
        const [now] = await rows<{ partner_id: string | null }>(
          tx,
          sql`select partner_id from clients where id = ${client}`,
        );
        await as(tx, owner, "owner", (i, a) =>
          setClientPartner(i, a, owner, client, partner, now!.partner_id),
        );
      }

      // Order A paid: R$ 45,00 accrued for the new partner.
      const paid = await payOrderA(tx, w, owner);
      expect(paid.paid?.commission).toMatchObject({ accrued: true, amountCents: 4_500 });
      const [accrued] = await rows<{ id: string; partner_id: string }>(
        tx,
        sql`select id, partner_id from partner_commissions where order_id = ${w.orderA}`,
      );
      expect(accrued!.partner_id).toBe(partner);

      // Paused: order B paid next accrues nothing, and the journal says why.
      await as(tx, owner, "owner", (i, a) => setPartnerStatus(i, a, owner, partner, "paused"));
      const pix = new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
      await readyToFinish(tx, w.installerB, w.jobB);
      await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
      const paidB = await as(tx, owner, "owner", (inner, audit) =>
        recordManualPayment(inner, audit, pix, owner, {
          orderId: w.orderB,
          draft: { method: "cash", amount: "450", date: localDate(new Date()), note: "" },
          expectedDueCents: 45_000,
        }),
      );
      expect(paidB.paid?.commission).toEqual({ accrued: false, reason: "not_active" });

      // The commission accrued before the pause is still paid out.
      const payout = await as(tx, owner, "owner", (i, a) =>
        payPartnerCommissions(i, a, owner, {
          partnerId: partner,
          commissionIds: [accrued!.id],
          expectedTotalCents: 4_500,
          method: "pix",
          paidOn: localDate(new Date()),
        }),
      );
      expect(payout).toMatchObject({ totalCents: 4_500, count: 1 });
    });
  });
});
