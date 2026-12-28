import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { LeadDraft } from "@/features/orders/new-lead";
import { withAudit, type DbExecutor } from "@/server/audit";
import { intakeLead, LeadIntakeError } from "@/server/leads/intake";
import { asOwner, inWorld } from "../installer/world";

// B-13 on a real PostgreSQL, as the app role with row-level security: the owner
// or a manager types a lead. A new phone makes a new client; a known phone adds
// the lead and the order to that client without changing its name or city.
// Consent to mailings is kept with its time and source. Every write has its
// journal entry, without the client's name, phone or words; a refused lead
// writes nothing.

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

const draft = (patch: Partial<LeadDraft> = {}): LeadDraft => ({
  phone: "(47) 98888-1234",
  name: "Beatriz",
  cityId: "blumenau",
  district: "Velha",
  task: "Varão e cortina no quarto",
  source: "ig_ads",
  campaignCode: "IG07",
  consent: true,
  ...patch,
});

const intake = (tx: DbExecutor, actorId: string, d: LeadDraft, now?: Date) =>
  withAudit(tx, { actorType: "user", actorId, actorRole: "manager", channel: "web" }, (inner, audit) =>
    intakeLead(inner, audit, actorId, d, now),
  );

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof LeadIntakeError) return error.code;
    throw error;
  }
};

const counts = (tx: DbExecutor) =>
  rows<{ clients: string; leads: string; orders: string; audit: string }>(
    tx,
    sql`select (select count(*) from clients) as clients, (select count(*) from leads) as leads,
               (select count(*) from orders) as orders, (select count(*) from audit_events) as audit`,
  ).then((r) => r[0]!);

describe("lead intake on the server (B-13)", () => {
  it("a new phone makes a client, a lead and an order in «Новая заявка», with consent kept", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const now = new Date("2026-12-20T13:00:00Z");
      const saved = await intake(tx, manager, draft(), now);
      expect(saved).toMatchObject({ isNewClient: true, consentAdded: false });
      expect(saved.orderNumber).toMatch(/^#\d{4}$/);

      const [client] = await rows<{
        name: string;
        phone_e164: string;
        district: string;
        source: string;
        campaign_code: string;
        channel: string;
        marketing_consent: boolean;
        consent_source: string;
        consent_at: Date;
      }>(
        tx,
        sql`select name, phone_e164, district, source, campaign_code, channel, marketing_consent, consent_source, consent_at
            from clients where id = ${saved.clientId}`,
      );
      expect(client).toMatchObject({
        name: "Beatriz",
        phone_e164: "+5547988881234",
        district: "Velha",
        source: "ig_ads",
        campaign_code: "IG07",
        channel: "B2C",
        marketing_consent: true,
        consent_source: "leadForm",
      });
      expect(new Date(client!.consent_at).toISOString()).toBe(now.toISOString());

      const [order] = await rows<{
        status: string;
        title: string;
        lead_id: string;
        created_by: string;
        city: string;
      }>(
        tx,
        sql`select o.status, o.title, o.lead_id, o.created_by, c.slug as city
            from orders o join cities c on c.id = o.city_id where o.id = ${saved.orderId}`,
      );
      expect(order).toEqual({
        status: "new_lead",
        title: "Varão e cortina no quarto",
        lead_id: saved.leadId,
        created_by: manager,
        city: "blumenau",
      });
      const [lead] = await rows<{ source: string; campaign_code: string; status: string }>(
        tx,
        sql`select source, campaign_code, status from leads where id = ${saved.leadId}`,
      );
      expect(lead).toEqual({ source: "ig_ads", campaign_code: "IG07", status: "open" });

      const journal = await rows<{ entity_type: string; summary_ru: string; diff: unknown }>(
        tx,
        sql`select entity_type, summary_ru, diff from audit_events
            where entity_id in (${saved.clientId}, ${saved.leadId}, ${saved.orderId}) order by seq`,
      );
      expect(journal.map((e) => `${e.entity_type}: ${e.summary_ru}`)).toEqual([
        "client: Новый клиент из заявки: Blumenau, IG реклама",
        "lead: Заявка: IG реклама · IG07",
        `order: Новый заказ ${saved.orderNumber} из заявки (IG реклама · IG07), Blumenau`,
      ]);
      // The client's name, phone and words stay out of the journal.
      const text = JSON.stringify(journal);
      expect(text).not.toContain("Beatriz");
      expect(text).not.toContain("98888");
      expect(text).not.toContain("Varão");
    });
  });

  it("a known phone adds the lead to that client, keeps its name and city, and adds consent once", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const first = await intake(tx, owner, draft({ consent: false, campaignCode: "" }));
      const again = await intake(
        tx,
        owner,
        draft({
          phone: "+55 47 98888-1234",
          name: "Bia",
          cityId: "balneario-camboriu",
          source: "referral",
          campaignCode: "",
          consent: true,
        }),
      );
      expect(again).toMatchObject({ isNewClient: false, consentAdded: true, clientId: first.clientId });
      const [client] = await rows<{ name: string; city: string; marketing_consent: boolean; leads: string }>(
        tx,
        sql`select c.name, ci.slug as city, c.marketing_consent,
                   (select count(*) from leads l where l.client_id = c.id) as leads
            from clients c join cities ci on ci.id = c.city_id where c.id = ${first.clientId}`,
      );
      expect(client).toEqual({ name: "Beatriz", city: "blumenau", marketing_consent: true, leads: "2" });
      // The new order goes to the city the lead asked for.
      const [order] = await rows<{ city: string }>(
        tx,
        sql`select ci.slug as city from orders o join cities ci on ci.id = o.city_id where o.id = ${again.orderId}`,
      );
      expect(order!.city).toBe("balneario-camboriu");
      // An unticked box never takes consent away.
      const third = await intake(tx, owner, draft({ consent: false }));
      expect(third.consentAdded).toBe(false);
      const [still] = await rows<{ marketing_consent: boolean }>(
        tx,
        sql`select marketing_consent from clients where id = ${first.clientId}`,
      );
      expect(still!.marketing_consent).toBe(true);
    });
  });

  it("refuses a bad form, an unknown city and an installer; nothing is written", async () => {
    await inWorld(async (tx, w) => {
      const manager = await personOf(tx, "manager");
      const before = await counts(tx);
      expect(await code(intake(tx, manager, draft({ phone: "123" })))).toBe("INVALID");
      expect(await code(intake(tx, manager, draft({ cityId: "sao-paulo" })))).toBe("INVALID");
      expect(await code(intake(tx, w.installerA, draft()))).toBe("FORBIDDEN");
      expect(await counts(tx)).toEqual(before);
    });
  });

  it("takes the number of an erased client as a new client, with nothing known about them (C-30)", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const first = await intake(tx, manager, draft({ phone: "47 97777-0000" }));
      await asOwner(tx, () =>
        tx.execute(sql`update clients set deleted_at = now() where id = ${first.clientId}`),
      );
      const again = await intake(tx, manager, draft({ phone: "47 97777-0000" }));
      expect(again).toMatchObject({ isNewClient: true });
      expect(again.clientId).not.toBe(first.clientId);
    });
  });
});
