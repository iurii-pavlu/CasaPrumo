import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { rowScopeOf } from "@/server/access/rows";
import type { NewPartnerForm } from "@/features/partners/logic";
import { CommissionError } from "@/server/partners/commissions";
import { createPartner } from "@/server/partners/partners";
import { dbRepositories } from "@/server/repositories/db";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld } from "../installer/world";

// B-42b on a real PostgreSQL, as the app role with row-level security: «+ Партнёр»
// saved on the server (a prospect; a commission only from the owner), and the
// partner card's commissions read by the owner and hidden from a manager.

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

const form = (patch: Partial<NewPartnerForm> = {}): NewPartnerForm => ({
  name: "Ateliê Ponto",
  type: "curtainShop",
  cityId: "blumenau",
  contactName: "Renata",
  phone: "(47) 3322-1100",
  commission: "",
  note: "Ligar na segunda",
  ...patch,
});

describe("partners on the server (B-42b)", () => {
  it("the owner adds a partner with terms, a manager without; a duplicate name or a bad form is refused", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");

      const saved = await as(tx, owner, "owner", (i, a) =>
        createPartner(i, a, owner, form({ commission: "7,5" })),
      );
      const [row] = await rows<{
        status: string;
        commission_bp: number;
        b2b_prices: boolean;
        contract_since: string;
        phone_e164: string;
        notes: string;
      }>(
        tx,
        sql`select status, commission_bp, b2b_prices, to_char(contract_since, 'YYYY-MM-DD') as contract_since, phone_e164, notes
            from partners where id = ${saved.id}`,
      );
      expect(row).toEqual({
        status: "prospect",
        commission_bp: 750,
        b2b_prices: true,
        contract_since: localDate(new Date()),
        phone_e164: "+554733221100",
        notes: "Ligar na segunda",
      });
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${saved.id}`,
      );
      expect(entry!.summary_ru).toMatch(
        /^Новый партнёр «Ateliê Ponto» \(салон штор, .+\), условия: 7,5%, цены B2B$/,
      );
      expect(entry!.summary_ru).not.toContain("3322");

      const plain = await as(tx, manager, "manager", (i, a) =>
        createPartner(i, a, manager, form({ name: "Arq. Vale", type: "architect" })),
      );
      const [prospect] = await rows<{ commission_bp: number; contract_since: string | null }>(
        tx,
        sql`select commission_bp, contract_since from partners where id = ${plain.id}`,
      );
      expect(prospect).toEqual({ commission_bp: 0, contract_since: null });

      expect(
        await code(
          as(tx, manager, "manager", (i, a) =>
            createPartner(i, a, manager, form({ name: "Outro", commission: "10" })),
          ),
        ),
      ).toBe("FORBIDDEN");
      expect(
        await code(
          as(tx, owner, "owner", (i, a) => createPartner(i, a, owner, form({ name: " ateliê ponto " }))),
        ),
      ).toBe("DUPLICATE");
      for (const bad of [{ phone: "123" }, { name: " " }, { commission: "60" }, { type: "bank" as never }])
        expect(
          await code(
            as(tx, owner, "owner", (i, a) => createPartner(i, a, owner, form({ name: "Novo", ...bad }))),
          ),
        ).toBe("INVALID");
      expect(
        await code(
          as(tx, owner, "owner", (i, a) =>
            createPartner(i, a, owner, form({ name: "Novo", cityId: "recife" as never })),
          ),
        ),
      ).toBe("NOT_FOUND");
    });
  });

  it("the card's commissions: the owner reads them with the payout day, a manager gets none", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const [partner] = await rows<{ id: string }>(
        tx,
        sql`insert into partners (name, type, status, commission_bp, contract_since)
            values ('Estúdio Teste', 'designer', 'active', 1000, '2026-01-01') returning id`,
      );
      const [entry] = await rows<{ id: string }>(
        tx,
        sql`insert into ledger_entries (type, category, amount_cents, date, method, description)
            values ('expense', 'payouts', 4500, '2026-12-10', 'pix', 'Комиссия партнёру') returning id`,
      );
      await rows(
        tx,
        sql`insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, status, paid_at, method, ledger_entry_id)
            values (${partner!.id}, ${w.orderA}, 45000, 1000, 4500, 'paid', now(), 'pix', ${entry!.id})`,
      );

      const forOwner = await dbRepositories(
        tx,
        rowScopeOf({ role: "owner", personId: owner }),
      ).partners.load();
      expect(forOwner.onServer).toBe(true);
      expect(forOwner.today).toBe(localDate(new Date()));
      expect(forOwner.commissions).toEqual([
        expect.objectContaining({
          partnerId: partner!.id,
          amountCents: 4_500,
          status: "paid",
          paidOn: "2026-12-10",
          method: "pix",
          payoutId: entry!.id,
        }),
      ]);
      expect(forOwner.partners.find((p) => p.id === partner!.id)?.contract?.commissionBp).toBe(1000);
      expect(forOwner.commissions[0]!.orderNumber).toMatch(/^#\d{4}$/);

      const forManager = await dbRepositories(
        tx,
        rowScopeOf({ role: "manager", personId: manager }),
      ).partners.load();
      // The manager sees the partner and its terms, but not the rate (the owner's, B-42).
      const managersView = forManager.partners.find((p) => p.id === partner!.id);
      expect(managersView?.contract).toMatchObject({ since: "2026-01-01", commissionBp: null });
      expect(forManager.commissions).toEqual([]);
    });
  });
});
