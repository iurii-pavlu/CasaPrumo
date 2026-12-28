import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { CampaignForm } from "@/features/marketing/campaign-logic";
import type { LeadDraft } from "@/features/orders/new-lead";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { intakeLead } from "@/server/leads/intake";
import { CampaignError, createCampaign, setCampaignActive } from "@/server/marketing/campaigns";
import { dbRepositories } from "@/server/repositories/db";
import { asOwner, inWorld } from "../installer/world";

// C-01 on a real PostgreSQL, as the app role with row-level security: the owner
// and a manager create and close campaigns, each with its journal entry; a lead
// with the code counts for its campaign, also one that came before it; the
// app's login can neither change a code nor delete a campaign.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const personOf = async (tx: DbExecutor, role: "owner" | "manager" | "contractor" | "accountant") => {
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
  work: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
) => withAudit(tx, { actorType: "user", actorId, actorRole: "manager", channel: "web" }, work);

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof CampaignError)
      return error.code === "INVALID" ? { INVALID: error.errors } : error.code;
    throw error;
  }
};

/** The PostgreSQL error code of a statement run as the owner of the app, in a savepoint. */
const denied = async (tx: DbExecutor, ownerId: string, query: ReturnType<typeof sql>) => {
  try {
    await tx.transaction(async (inner) => {
      await setRowScope(inner, rowScopeOf({ role: "owner", personId: ownerId }));
      await inner.execute(query);
    });
    return null;
  } catch (error) {
    return (error as { cause?: { code?: string } }).cause?.code ?? "unknown";
  }
};

const form = (patch: Partial<CampaignForm> = {}): CampaignForm => ({
  code: "ig07",
  name: "Suporte de TV · Reels",
  channel: "meta",
  cityId: "blumenau",
  contractorId: "",
  ...patch,
});

const lead = (patch: Partial<LeadDraft> = {}): LeadDraft => ({
  phone: "(47) 98888-1234",
  name: "Beatriz",
  cityId: "blumenau",
  district: "Velha",
  task: "Suporte de TV na sala",
  source: "other",
  campaignCode: "IG07",
  consent: false,
  ...patch,
});

describe("campaigns on the server (C-01)", () => {
  it("a manager creates a campaign, closes it and opens it again, each step journalled", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const { id, code } = await as(tx, manager, (i, a) => createCampaign(i, a, manager, form()));
      expect(code).toBe("IG07");
      const at = new Date("2027-01-15T12:00:00Z");
      await as(tx, manager, (i, a) => setCampaignActive(i, a, manager, id, false, at));
      expect(await refusal(as(tx, manager, (i, a) => setCampaignActive(i, a, manager, id, false)))).toBe(
        "UNCHANGED",
      );
      const [closed] = await rows<{ active: boolean; closed_at: Date; created_by: string }>(
        tx,
        sql`select active, closed_at, created_by from campaigns where id = ${id}`,
      );
      expect(closed).toMatchObject({ active: false, created_by: manager });
      expect(new Date(closed!.closed_at).toISOString()).toBe(at.toISOString());
      await as(tx, manager, (i, a) => setCampaignActive(i, a, manager, id, true));

      const journal = await rows<{ section: string; action: string; summary_ru: string }>(
        tx,
        sql`select section, action, summary_ru from audit_events where entity_id = ${id} order by seq`,
      );
      expect(journal).toEqual([
        {
          section: "marketing",
          action: "create",
          summary_ru: "Новая кампания IG07 «Suporte de TV · Reels»: Meta Ads, Blumenau",
        },
        {
          section: "marketing",
          action: "update",
          summary_ru: "Кампания IG07 «Suporte de TV · Reels» закрыта",
        },
        {
          section: "marketing",
          action: "update",
          summary_ru: "Кампания IG07 «Suporte de TV · Reels» открыта снова",
        },
      ]);
    });
  });

  it("refuses a taken code, a bad form, another person's id as contractor, and anyone but owner and manager", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const contractor = await personOf(tx, "contractor");
      const create = (actor: string, patch: Partial<CampaignForm>) =>
        refusal(as(tx, actor, (i, a) => createCampaign(i, a, actor, form(patch))));
      const before = await rows(tx, sql`select count(*) as n from campaigns`);
      // IG03 is in the seed; a closed campaign's code (GA02) is taken as well.
      expect(await create(owner, { code: "IG03" })).toEqual({ INVALID: { code: "taken" } });
      expect(await create(owner, { code: "GA02" })).toEqual({ INVALID: { code: "taken" } });
      expect(await create(owner, { code: "IGDM" })).toEqual({ INVALID: { code: "reserved" } });
      expect(await create(owner, { cityId: "sao-paulo" })).toEqual({ INVALID: { cityId: "invalid" } });
      expect(await create(owner, { contractorId: w.installerA })).toEqual({
        INVALID: { contractorId: "invalid" },
      });
      expect(await create(w.installerA, {})).toBe("FORBIDDEN");
      expect(await create(contractor, {})).toBe("FORBIDDEN");
      expect(await refusal(as(tx, owner, (i, a) => setCampaignActive(i, a, owner, w.jobA, false)))).toBe(
        "NOT_FOUND",
      );
      expect(await rows(tx, sql`select count(*) as n from campaigns`)).toEqual(before);
    });
  });

  it("a lead's code gives its source and counts for the campaign, closed or entered later too", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const intake = (patch: Partial<LeadDraft>) =>
        as(tx, owner, (i, a) => intakeLead(i, a, owner, lead(patch)));
      const load = () => dbRepositories(tx, rowScopeOf({ role: "owner", personId: owner })).marketing.load();

      // Before the campaign exists the code is kept and nothing is guessed.
      expect(await intake({})).toMatchObject({ source: "other", campaignCode: "IG07" });
      const { id } = await as(tx, owner, (i, a) => createCampaign(i, a, owner, form({ cityId: "all" })));
      expect((await load()).campaigns.find((c) => c.id === id)).toMatchObject({
        code: "IG07",
        channel: "meta",
        cityId: null,
        active: true,
        leads: 1,
        spendCents: null,
      });

      await as(tx, owner, (i, a) => setCampaignActive(i, a, owner, id, false));
      expect(await intake({ campaignCode: "(ig07)" })).toMatchObject({ source: "ig_ads" });
      // A source the person chose stays.
      expect(await intake({ source: "referral" })).toMatchObject({ source: "referral" });
      const data = await load();
      expect(data.campaigns.find((c) => c.id === id)).toMatchObject({ active: false, leads: 3 });
      expect(data.onServer).toBe(true);

      // The lead form gets the same campaigns, and the funnel events carry the code.
      const orders = await dbRepositories(tx, rowScopeOf({ role: "owner", personId: owner })).orders.load();
      expect(orders.campaigns).toContainEqual({
        code: "IG07",
        name: "Suporte de TV · Reels",
        channel: "meta",
      });
      const [events] = await rows<{ n: string }>(
        tx,
        sql`select count(*) as n from metric_events where campaign_code = 'IG07' and stage = 'dialog_started'`,
      );
      expect(events!.n).toBe("3");
    });
  });

  it("the WhatsApp number of the links is the company's phone from Settings, null until it is there", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const digits = async () =>
        (await dbRepositories(tx, rowScopeOf({ role: "owner", personId: owner })).marketing.load())
          .whatsappDigits;
      expect(await digits()).toBeNull();
      await rows(
        tx,
        sql`insert into settings (key, value, version, effective_from)
            values ('company.legal', '{"tradeName": "Casa Prumo", "phone": "(47) 90000-0000"}', 1, now() - interval '1 minute')`,
      );
      expect(await digits()).toBe("5547900000000");
    });
  });

  it("the app's login cannot change a code or delete a campaign; a contractor sees own ones only, an installer and the accountant none", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const contractor = await personOf(tx, "contractor");
      expect(await denied(tx, owner, sql`update campaigns set code = 'IG99' where code = 'IG03'`)).toBe(
        "42501",
      );
      expect(await denied(tx, owner, sql`delete from campaigns where code = 'IG03'`)).toBe("42501");
      // C-15: one campaign is taken away from the contractor and leaves their sight.
      await rows(tx, sql`update campaigns set contractor_id = null where code = 'IG03'`);
      const own = await rows<{ code: string }>(
        tx,
        sql`select code from campaigns where contractor_id = ${contractor} order by code`,
      );
      expect(own.length).toBeGreaterThan(0);
      await tx.transaction(async (inner) => {
        await setRowScope(inner, rowScopeOf({ role: "contractor", personId: contractor }));
        expect((await inner.execute(sql`select code from campaigns order by code`)).rows).toEqual(own);
      });
      for (const [role, personId] of [
        ["installer", w.installerA],
        ["accountant", await personOf(tx, "accountant")],
      ] as const)
        await tx.transaction(async (inner) => {
          await setRowScope(inner, rowScopeOf({ role, personId }));
          const { rows: seen } = await inner.execute(sql`select id from campaigns`);
          expect(seen, role).toEqual([]);
        });
    });
  });
});
