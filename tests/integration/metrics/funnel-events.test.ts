import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { LeadDraft } from "@/features/orders/new-lead";
import type { MoveDraft } from "@/features/orders/move-form";
import { withAudit, type DbExecutor } from "@/server/audit";
import { intakeLead } from "@/server/leads/intake";
import { recordOrderStep, syncFunnelEvents } from "@/server/metrics/events";
import { moveOrder } from "@/server/orders/moves";
import type { PixProvider } from "@/server/payments/types";
import { asOwner, inWorld } from "../installer/world";

// B-34 on a real PostgreSQL, as the app role with row-level security: the lead
// intake, the board moves and a 5★ review write their funnel steps in their own
// transaction; the job `metric_events_sync` writes what the data shows and the
// stream lacks (paid and repeat orders, every lead and order before B-34). One
// event per lead or order and stage, so every funnel count is a count of them.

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

const sync = (tx: DbExecutor) => asOwner(tx, () => syncFunnelEvents(tx));

interface Step {
  stage: string;
  ts: string;
  channel: string | null;
  campaign_code: string | null;
  value_cents: number | null;
  source: string;
}

const stepsOf = async (tx: DbExecutor, column: "lead_id" | "order_id", id: string): Promise<Step[]> =>
  (
    await rows<{
      stage: string;
      ts: Date;
      channel: string | null;
      campaign_code: string | null;
      value_cents: string | null;
      source: string;
    }>(
      tx,
      sql`select stage, ts, channel, campaign_code, value_cents, source from metric_events
          where ${sql.identifier(column)} = ${id} order by ts, stage::text`,
    )
  ).map((e) => ({
    ...e,
    ts: new Date(e.ts).toISOString(),
    value_cents: e.value_cents === null ? null : Number(e.value_cents),
  }));

const intake = (tx: DbExecutor, actorId: string, patch: Partial<LeadDraft>, now: Date) =>
  withAudit(tx, { actorType: "user", actorId, actorRole: "manager", channel: "web" }, (inner, audit) =>
    intakeLead(
      inner,
      audit,
      actorId,
      {
        phone: "(47) 98888-4321",
        name: "Joana",
        cityId: "blumenau",
        district: "",
        task: "Cortina na sala",
        source: "ig_ads",
        campaignCode: "IG07",
        consent: false,
        ...patch,
      },
      now,
    ),
  );

const noBank: PixProvider = {
  name: "test",
  createCharge: () => Promise.reject(new Error("no charges in this test")),
  getCharge: () => Promise.reject(new Error("no charges in this test")),
  cancelCharge: () => Promise.reject(new Error("no charges in this test")),
} as unknown as PixProvider;

const move = (tx: DbExecutor, actorId: string, orderId: string, draft: MoveDraft, now: Date) =>
  rows<{ number: number }>(tx, sql`select number from orders where id = ${orderId}`).then(([o]) =>
    withAudit(tx, { actorType: "user", actorId, actorRole: "owner", channel: "web" }, (inner, audit) =>
      moveOrder(
        inner,
        audit,
        noBank,
        actorId,
        { orderNumber: `#${String(o!.number).padStart(4, "0")}`, draft },
        now,
      ),
    ),
  );

/** A fresh lead's order without a quote or an amount. */
const newOrder = async (tx: DbExecutor) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`insert into orders (client_id, city_id, title, status)
          select c.id, c.city_id, 'Varão no quarto', 'new_lead'
          from clients c where c.city_id is not null order by c.name limit 1
          returning id`,
    )
  )[0]!.id;

describe("funnel events (B-34)", () => {
  it("the seeded funnel counts the leads and orders, and a second sync writes nothing", async () => {
    await inWorld(async (tx) => {
      await sync(tx); // the world's own orders, added after the seed
      const [counts] = await rows<Record<string, string>>(
        tx,
        sql`select
          (select count(*) from metric_events where stage = 'dialog_started') as dialogs,
          (select count(*) from leads where deleted_at is null and status <> 'duplicate') as leads,
          (select count(*) from metric_events where stage = 'quote_sent') as quotes,
          (select count(*) from orders o where exists (select 1 from quotes q where q.order_id = o.id and q.sent_at is not null)) as sent_orders,
          (select count(*) from metric_events where stage = 'paid') as paid,
          (select count(*) from orders where status = 'paid' and paid_at is not null) as paid_orders,
          (select coalesce(sum(value_cents), 0) from metric_events where stage = 'paid') as paid_value,
          (select coalesce(sum(final_amount_cents), 0) from orders where status = 'paid' and paid_at is not null) as paid_amount,
          (select count(*) from metric_events where stage = 'quote_accepted') as agreed,
          (select count(*) from orders o where o.status in ('job_scheduled', 'awaiting_payment', 'partially_paid', 'paid')
             or (o.status = 'visit_scheduled' and exists (select 1 from quotes q where q.order_id = o.id and q.sent_at is not null))) as agreed_orders,
          (select count(*) from metric_events where stage = 'review_5star') as reviews,
          (select count(*) from reviews where rating = 5) as five_star,
          (select count(distinct idempotency_key) = count(*) from metric_events) as unique_keys`,
      );
      expect(Number(counts!.dialogs)).toBeGreaterThan(0);
      expect(counts!.dialogs).toBe(counts!.leads);
      expect(counts!.quotes).toBe(counts!.sent_orders);
      expect(counts!.paid).toBe(counts!.paid_orders);
      expect(counts!.paid_value).toBe(counts!.paid_amount);
      expect(counts!.agreed).toBe(counts!.agreed_orders);
      expect(counts!.reviews).toBe(counts!.five_star);
      expect(counts!.unique_keys).toBe(true);
      expect(await sync(tx)).toEqual({ added: {}, total: 0 });
    });
  });

  it("a lead typed by a manager writes its dialog and qualified lead once; a referral also its referral step", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const now = new Date("2026-12-20T13:00:00Z");
      const lead = await intake(tx, manager, {}, now);
      const at = now.toISOString();
      const step = { ts: at, channel: "ig_ads", campaign_code: "IG07", value_cents: null, source: "app" };
      expect(await stepsOf(tx, "lead_id", lead.leadId)).toEqual([
        { stage: "dialog_started", ...step },
        { stage: "lead_qualified", ...step },
      ]);
      const [event] = await rows<{ city: string; order_id: string; client_id: string }>(
        tx,
        sql`select c.slug as city, m.order_id, m.client_id from metric_events m join cities c on c.id = m.city_id
            where m.lead_id = ${lead.leadId} and m.stage = 'dialog_started'`,
      );
      expect(event).toEqual({ city: "blumenau", order_id: lead.orderId, client_id: lead.clientId });

      const referral = await intake(
        tx,
        manager,
        { phone: "(47) 98888-5555", source: "referral", campaignCode: "" },
        now,
      );
      expect((await stepsOf(tx, "lead_id", referral.leadId)).map((e) => [e.stage, e.channel])).toEqual([
        ["dialog_started", "referral"],
        ["lead_qualified", "referral"],
        ["referral_lead", "referral"],
      ]);
      // The job finds nothing to add for them.
      await sync(tx);
      expect(await stepsOf(tx, "lead_id", lead.leadId)).toHaveLength(2);
      expect(await stepsOf(tx, "lead_id", referral.leadId)).toHaveLength(3);
    });
  });

  it("board moves write the quote sent and the client's agreement once; a visit before a quote is not an agreement", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const t = (h: number) => new Date(Date.UTC(2026, 11, 20, h));

      const quoted = await newOrder(tx);
      await move(tx, manager, quoted, { from: "new_lead", to: "quote_sent" }, t(12));
      await move(tx, manager, quoted, { from: "quote_sent", to: "visit_scheduled" }, t(13));
      await move(tx, manager, quoted, { from: "visit_scheduled", to: "quote_sent" }, t(14));
      await move(tx, manager, quoted, { from: "quote_sent", to: "visit_scheduled" }, t(15));
      expect((await stepsOf(tx, "order_id", quoted)).map((e) => [e.stage, e.ts, e.source])).toEqual([
        ["quote_sent", t(12).toISOString(), "app"],
        ["quote_accepted", t(13).toISOString(), "app"],
      ]);

      const measured = await newOrder(tx);
      await move(tx, manager, measured, { from: "new_lead", to: "visit_scheduled" }, t(12));
      expect(await stepsOf(tx, "order_id", measured)).toEqual([]);
      await move(tx, manager, measured, { from: "visit_scheduled", to: "job_scheduled" }, t(16));
      expect((await stepsOf(tx, "order_id", measured)).map((e) => [e.stage, e.ts])).toEqual([
        ["quote_accepted", t(16).toISOString()],
      ]);
      await sync(tx);
      expect(await stepsOf(tx, "order_id", measured)).toHaveLength(1);
    });
  });

  it("the job writes a paid order at its paid time and amount, and a client's next paid order as a repeat", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const paidAt = new Date("2026-12-20T18:00:00Z");
      await move(
        tx,
        owner,
        w.orderA,
        { from: "job_scheduled", to: "paid", overrideReason: "Dinheiro na mão" },
        paidAt,
      );
      // The paid mark itself writes no event: the money paths stay as they are.
      expect((await stepsOf(tx, "order_id", w.orderA)).map((e) => e.stage)).toEqual([]);
      await sync(tx);
      expect(
        (await stepsOf(tx, "order_id", w.orderA)).map((e) => [e.stage, e.ts, e.value_cents, e.source]),
      ).toEqual([
        // The agreement had no board move; the job dates it by the paid mark.
        ["paid", paidAt.toISOString(), 45_000, "job"],
        ["quote_accepted", paidAt.toISOString(), 45_000, "job"],
      ]);

      const [next] = await rows<{ id: string }>(
        tx,
        sql`insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at)
            select client_id, city_id, 'Prateleiras', 'paid', 30000, ${new Date("2026-12-21T12:00:00Z")}
            from orders where id = ${w.orderA}
            returning id`,
      );
      const added = await sync(tx);
      expect(added.added).toEqual({ paid: 1, quote_accepted: 1, repeat_order: 1 });
      expect((await stepsOf(tx, "order_id", next!.id)).map((e) => [e.stage, e.value_cents])).toEqual([
        ["paid", 30_000],
        ["quote_accepted", 30_000],
        ["repeat_order", 30_000],
      ]);
    });
  });

  it("a 5★ review is a step once; a step that cannot be written never undoes the caller's work", async () => {
    await inWorld(async (tx, w) => {
      const at = new Date("2026-12-20T20:00:00Z");
      const write = () => asOwner(tx, () => recordOrderStep(tx, w.orderB, "review_5star", at));
      expect(await write()).toBe(1);
      expect(await write()).toBe(0);
      expect((await stepsOf(tx, "order_id", w.orderB)).map((e) => e.stage)).toContain("review_5star");
      // An unknown order: nothing is written and nothing is thrown.
      expect(
        await asOwner(tx, () =>
          recordOrderStep(tx, "00000000-0000-4000-8000-000000000000", "quote_sent", at),
        ),
      ).toBe(0);
      expect(await asOwner(tx, () => recordOrderStep(tx, "not-a-uuid", "quote_sent", at))).toBe(0);
      // The transaction is still usable after the failed savepoint.
      expect((await rows<{ ok: number }>(tx, sql`select 1 as ok`))[0]).toEqual({ ok: 1 });
    });
  });
});
