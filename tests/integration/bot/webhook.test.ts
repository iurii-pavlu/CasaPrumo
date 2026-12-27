import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, setRowScope, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit";
import { receiveBotWebhook } from "@/server/bot/webhook";
import { syncFunnelEvents } from "@/server/metrics/events";
import { asOwner, inWorld } from "../installer/world";

// C-09 on a real PostgreSQL, as the app role with row-level security: the recorded payloads of the
// Instagram Direct bot. One conversation per contact, each step once, the funnel's steps once, one
// lead without a client at the WhatsApp tap or the ask for a person, the owner told in Telegram,
// and nothing personal in the journal. A wrong secret writes nothing at all.

const SECRET = "test-manychat-secret-0123456789abcdef";
const CONTACT = "1000000001";
/** Monday 21/12/2026, 10:05 in São Paulo: inside the working hours. */
const NOW = new Date("2026-12-21T13:05:00Z");

const payload = (name: string, patch: Record<string, unknown> = {}) =>
  JSON.stringify({
    ...(JSON.parse(
      readFileSync(join(process.cwd(), "src/server/bot/fixtures", `${name}.json`), "utf8"),
    ) as Record<string, unknown>),
    ...patch,
  });

const send = (tx: DbExecutor, body: string, now = NOW, providedSecret: string | null = SECRET) =>
  receiveBotWebhook(tx, { body, providedSecret }, SECRET, now);

const FLOW = ["01-started", "02-city", "03-district", "04-service", "05-photo", "06-wa-clicked"] as const;

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const conversation = async (tx: DbExecutor) =>
  (
    await rows<{
      id: string;
      status: string;
      city: string | null;
      city_slug: string | null;
      district: string | null;
      service: string | null;
      photo_url: string | null;
      last_step: string;
      qualified_at: Date | null;
      wa_clicked_at: Date | null;
      human_requested_at: Date | null;
      lead_id: string | null;
    }>(
      tx,
      sql`select b.*, c.slug as city_slug from bot_conversations b left join cities c on c.id = b.city_id
          where b.manychat_contact_id = ${CONTACT}`,
    )
  )[0]!;

const steps = (tx: DbExecutor) =>
  rows<{ event: string; step: string }>(
    tx,
    sql`select event::text as event, step from bot_step_events order by ts, created_at, id`,
  );

const funnel = (tx: DbExecutor) =>
  rows<{ stage: string; channel: string; campaign_code: string; city: string | null; lead: boolean }>(
    tx,
    sql`select m.stage::text as stage, m.channel::text as channel, m.campaign_code, c.slug as city,
               m.lead_id is not null as lead
        from metric_events m left join cities c on c.id = m.city_id where m.source = 'bot' order by m.ts, m.stage`,
  );

const botLeads = (tx: DbExecutor) =>
  rows<{ id: string; client_id: string | null; campaign_code: string; status: string }>(
    tx,
    sql`select id, client_id, campaign_code, status::text as status from leads where client_id is null`,
  );

const alerts = (tx: DbExecutor) =>
  rows<{ urgent: boolean; due_at: Date; texts: { ru: string } }>(
    tx,
    sql`select urgent, due_at, texts from notification_outbox where event_type = 'humanRequested' order by created_at`,
  );

const journal = (tx: DbExecutor) =>
  rows<{ section: string; action: string; entity_type: string; result: string; text: string }>(
    tx,
    sql`select section::text as section, action, entity_type, result::text as result, summary_ru || ' ' || coalesce(diff::text, '') as text
        from audit_events where actor_type = 'webhook' and occurred_at >= now() order by seq`,
  );

describe("Instagram bot webhook (C-09)", () => {
  it("takes a whole conversation: one row, each step once, the funnel and one lead without a client", async () => {
    await inWorld(async (tx) => {
      const before = (await journal(tx)).length;
      for (const name of FLOW) expect(await send(tx, payload(name))).toEqual({ status: 200, code: "OK" });

      expect(await conversation(tx)).toMatchObject({
        status: "wa_clicked",
        city: "Blumenau",
        city_slug: "blumenau",
        district: "Velha",
        service: "Cortinas e persianas",
        photo_url: "https://media.example/bot/photo-1.jpg",
        last_step: "whatsapp",
        human_requested_at: null,
      });
      expect((await steps(tx)).map((s) => s.step)).toEqual([
        "greeting",
        "city",
        "district",
        "service",
        "photo",
        "whatsapp",
      ]);
      expect(await funnel(tx)).toEqual([
        { stage: "dialog_started", channel: "instagram_dm", campaign_code: "IGDM", city: null, lead: false },
        {
          stage: "lead_qualified",
          channel: "instagram_dm",
          campaign_code: "IGDM",
          city: "blumenau",
          lead: false,
        },
      ]);
      const leads = await botLeads(tx);
      expect(leads).toEqual([
        { id: (await conversation(tx)).lead_id, client_id: null, campaign_code: "IGDM", status: "open" },
      ]);
      expect(await alerts(tx)).toEqual([]);

      // One entry per step and one for the lead, nothing personal in them.
      const entries = (await journal(tx)).slice(before);
      expect(entries).toHaveLength(FLOW.length + 1);
      expect(entries[0]).toMatchObject({
        section: "marketing",
        action: "create",
        entity_type: "bot_conversation",
      });
      expect(entries.filter((e) => e.entity_type === "lead")).toHaveLength(1);
      const text = entries.map((e) => e.text).join(" ");
      for (const personal of ["Marina", "cliente.exemplo", "Velha", "Cortinas", "media.example", CONTACT])
        expect(text).not.toContain(personal);
    });
  });

  it("answers a repeat 200 and writes nothing, not even a journal entry", async () => {
    await inWorld(async (tx) => {
      for (const name of FLOW) await send(tx, payload(name));
      const state = async () => ({
        conversation: await conversation(tx),
        steps: await steps(tx),
        funnel: await funnel(tx),
        leads: await botLeads(tx),
        journal: (await journal(tx)).length,
      });
      const before = await state();
      for (const name of FLOW)
        expect(await send(tx, payload(name), new Date(NOW.getTime() + 60_000))).toEqual({
          status: 200,
          code: "REPEAT",
        });
      expect(await state()).toEqual(before);
    });
  });

  it("a wrong, missing or unset secret is refused and writes nothing; a bad body is journalled once", async () => {
    await inWorld(async (tx) => {
      const before = (await journal(tx)).length;
      for (const secret of [null, "", "wrong", `${SECRET}x`])
        expect((await send(tx, payload("01-started"), NOW, secret)).status).toBe(401);
      for (const unset of ["", "short"])
        expect(
          (await receiveBotWebhook(tx, { body: payload("01-started"), providedSecret: unset }, unset, NOW))
            .status,
        ).toBe(401);
      expect((await journal(tx)).length).toBe(before);

      expect(await send(tx, '{"event":"step","first_name":"Marina"}')).toEqual({
        status: 400,
        code: "WEBHOOK_INVALID",
      });
      const entries = (await journal(tx)).slice(before);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ action: "webhook_received", result: "error" });
      expect(entries[0]!.text).not.toContain("Marina");
      expect(await conversation(tx)).toBeUndefined();
    });
  });

  it("tells the owner at once inside the working hours, with one lead, and a later ask again", async () => {
    await inWorld(async (tx) => {
      await send(tx, payload("02-city"));
      await send(tx, payload("human-requested"));
      const [first] = await alerts(tx);
      expect(first).toMatchObject({ urgent: true });
      expect(new Date(first!.due_at)).toEqual(NOW);
      expect(first!.texts.ru).toContain("просит человека (21/12 10:00, Blumenau)");
      expect(first!.texts.ru).not.toContain("Marina");
      expect(await botLeads(tx)).toHaveLength(1);
      expect((await conversation(tx)).status).toBe("human_requested");

      // The same call again: a repeat.
      expect((await send(tx, payload("human-requested"))).code).toBe("REPEAT");
      expect(await alerts(tx)).toHaveLength(1);

      // The same button an hour later: the person still waits.
      const later = new Date(NOW.getTime() + 3_600_000);
      expect(
        (await send(tx, payload("human-requested", { timestamp: later.toISOString() }), later)).code,
      ).toBe("OK");
      expect(await alerts(tx)).toHaveLength(2);
      expect(await botLeads(tx)).toHaveLength(1);
      expect(await steps(tx)).toHaveLength(2);
    });
  });

  it("outside the working hours the alert waits for the end of the quiet hours", async () => {
    await inWorld(async (tx) => {
      const night = new Date("2026-12-22T01:40:00Z");
      await send(tx, payload("human-requested", { timestamp: "" }), night);
      const [alert] = await alerts(tx);
      expect(alert).toMatchObject({ urgent: false });
      expect(new Date(alert!.due_at)).toEqual(new Date("2026-12-22T10:00:00Z"));
      expect(alert!.texts.ru).toContain("21/12 22:40");
    });
  });

  it("on a day closed in the person's city the alert is not urgent, in another city it is (C-02)", async () => {
    // Thursday 02/09/2027, 10:00: a municipal holiday of Blumenau only.
    const holiday = new Date("2027-09-02T13:00:00Z");
    for (const [city, urgent] of [
      ["Blumenau", false],
      ["Balneário Camboriú", true],
    ] as const)
      await inWorld(async (tx) => {
        await send(tx, payload("human-requested", { city, timestamp: "" }), holiday);
        expect([city, (await alerts(tx))[0]!.urgent]).toEqual([city, urgent]);
      });
  });

  it("a city we do not serve is out of area and not qualified until the person picks one we serve", async () => {
    await inWorld(async (tx) => {
      await send(tx, payload("out-of-area", { service: "Cortinas e persianas" }));
      expect(await conversation(tx)).toMatchObject({
        status: "out_of_area",
        city: "Joinville",
        city_slug: null,
        qualified_at: null,
        lead_id: null,
      });
      expect((await funnel(tx)).map((e) => e.stage)).toEqual(["dialog_started"]);

      await send(tx, payload("04-service", { city: "Balneário Camboriú" }));
      expect(await conversation(tx)).toMatchObject({ status: "active", city_slug: "balneario-camboriu" });
      expect((await funnel(tx)).map((e) => e.stage)).toEqual(["dialog_started", "lead_qualified"]);
    });
  });

  it("a late, older step is kept but does not undo newer answers", async () => {
    await inWorld(async (tx) => {
      await send(tx, payload("04-service"));
      await send(tx, payload("02-city", { city: "Balneário Camboriú", district: "Centro" }));
      expect(await conversation(tx)).toMatchObject({
        city_slug: "blumenau",
        district: "Velha",
        last_step: "service",
      });
      expect((await steps(tx)).map((s) => s.step)).toEqual(["city", "service"]);
    });
  });

  it("the funnel job never counts a bot lead a second time, also once it has a client (C-14)", async () => {
    await inWorld(async (tx) => {
      for (const name of FLOW) await send(tx, payload(name));
      const { lead_id: leadId } = await conversation(tx);
      await asOwner(tx, () => syncFunnelEvents(tx));
      const count = () =>
        rows<{ n: number }>(
          tx,
          sql`select count(*)::int as n from metric_events where idempotency_key like ${`lead:${leadId}:%`}`,
        );
      expect((await count())[0]!.n).toBe(0);
      await rows(tx, sql`update leads set client_id = (select id from clients limit 1) where id = ${leadId}`);
      await asOwner(tx, () => syncFunnelEvents(tx));
      expect((await count())[0]!.n).toBe(0);
    });
  });

  it("the owner and a manager read conversations, other roles see none, and no person writes them", async () => {
    await inWorld(async (tx, w) => {
      await send(tx, payload("01-started"));
      const seen = async () => {
        const { rows: found } = await tx.execute<{ c: number; s: number }>(
          sql`select (select count(*)::int from bot_conversations) as c, (select count(*)::int from bot_step_events) as s`,
        );
        return [found[0]!.c, found[0]!.s];
      };
      for (const [role, expected] of [
        ["owner", [1, 1]],
        ["manager", [1, 1]],
        ["installer", [0, 0]],
        ["contractor", [0, 0]],
        ["accountant", [0, 0]],
      ] as const) {
        await setRowScope(tx, rowScopeOf({ role, personId: w.installerA }));
        expect([role, await seen()]).toEqual([role, expected]);
        const { rowCount } = await tx.execute(sql`update bot_conversations set first_name = 'X'`);
        expect([role, rowCount]).toEqual([role, 0]);
      }
      await setRowScope(tx, systemScope);
      await expect(
        tx.transaction((sp) => sp.execute(sql`update bot_step_events set step = 'x'`)),
      ).rejects.toThrow();
      await expect(tx.transaction((sp) => sp.execute(sql`delete from bot_conversations`))).rejects.toThrow();
    });
  });

  it("a lead without a client is refused for any other source, and the agents' lead view shows the bot's", async () => {
    await inWorld(async (tx) => {
      await setRowScope(tx, systemScope);
      await expect(
        tx.transaction((sp) => sp.execute(sql`insert into leads (source) values ('ig_ads')`)),
      ).rejects.toThrow();
      for (const name of FLOW) await send(tx, payload(name));
      const { lead_id: leadId } = await conversation(tx);
      const [row] = await rows<{ source: string; city: string; campaign_code: string }>(
        tx,
        sql`select source, city, campaign_code from reporting.v_leads where lead_id = ${leadId}`,
      );
      expect(row).toEqual({ source: "instagram_dm", city: "blumenau", campaign_code: "IGDM" });
    });
  });
});
