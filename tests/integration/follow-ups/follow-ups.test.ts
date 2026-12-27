import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { FollowUpError, markClientReplied, openFollowUp, planFollowUps } from "@/server/follow-ups/service";
import { moveOrder } from "@/server/orders/moves";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { asOwner, inWorld } from "../installer/world";

// B-18 on a real PostgreSQL, as the app role with row-level security: the
// seeded quotes #0142 and #0143 wait for an answer with their +24 h / +72 h
// follow-ups. «Открыть WhatsApp» prepares the PT-BR chat and marks the
// follow-up sent; «Клиент ответил» cancels the order's pending follow-ups, and
// so does a move of the order out of «Смета отправлена». Every change has its
// journal entry, without the client's name, phone or the text.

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
  work: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
) => withAudit(tx, { actorType: "user", actorId, actorRole: "manager", channel: "web" }, work);

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof FollowUpError) return error.code;
    throw error;
  }
};

/** The follow-ups of an order, by kind. */
const followUpsOf = (tx: DbExecutor, number: number) =>
  rows<{ id: string; kind: string; status: string; message_id: string | null }>(
    tx,
    sql`select f.id, f.kind, f.status, f.message_id from follow_ups f
        join quotes q on q.id = f.quote_id join orders o on o.id = q.order_id
        where o.number = ${number} order by f.kind`,
  );

describe("follow-ups of a sent quote (B-18)", () => {
  it("«Открыть WhatsApp» prepares the chat and marks the follow-up sent, once", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const pending = (await followUpsOf(tx, 142)).find((f) => f.status === "pending");
      expect(pending).toBeDefined();

      const opened = await as(tx, manager, (inner, audit) =>
        openFollowUp(inner, audit, manager, pending!.id),
      );
      expect(opened.orderNumber).toBe("#0142");
      expect(opened.text).toMatch(/^Olá, \S+! /);
      expect(opened.waLink).toMatch(/^https:\/\/wa\.me\/55\d{10,11}\?text=/);
      const [message] = await rows<{ status: string; rendered_text: string; quote_id: string | null }>(
        tx,
        sql`select status, rendered_text, quote_id from message_queue where id = ${opened.messageId}`,
      );
      expect(message).toEqual({ status: "sent_marked", rendered_text: opened.text, quote_id: null });
      const after = (await followUpsOf(tx, 142)).find((f) => f.id === pending!.id);
      expect(after).toMatchObject({ status: "sent_marked", message_id: opened.messageId });

      expect(
        await code(as(tx, manager, (inner, audit) => openFollowUp(inner, audit, manager, pending!.id))),
      ).toBe("NOT_PENDING");
      const journal = await rows<{ action: string; summary_ru: string; diff: unknown }>(
        tx,
        sql`select action, summary_ru, diff from audit_events where entity_id = ${pending!.id} order by seq`,
      );
      expect(journal.at(-1)?.summary_ru).toMatch(
        /^Напоминание \+(24|72) ч по смете заказа #0142 открыто в WhatsApp$/,
      );
      expect(JSON.stringify(journal)).not.toContain("Olá");
    });
  });

  it("«Клиент ответил» cancels the order's pending follow-ups; a second tap finds none", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const before = await followUpsOf(tx, 143);
      const pendingBefore = before.filter((f) => f.status === "pending").length;
      expect(pendingBefore).toBeGreaterThan(0);

      const replied = await as(tx, owner, (inner, audit) => markClientReplied(inner, audit, owner, "#0143"));
      expect(replied).toEqual({ orderNumber: "#0143", cancelled: pendingBefore });
      expect((await followUpsOf(tx, 143)).filter((f) => f.status === "pending")).toEqual([]);
      expect(
        await code(as(tx, owner, (inner, audit) => markClientReplied(inner, audit, owner, "#0143"))),
      ).toBe("NONE_PENDING");
    });
  });

  it("moving the order out of «Смета отправлена» cancels its follow-ups; an installer is refused", async () => {
    await inWorld(async (tx, w) => {
      const manager = await personOf(tx, "manager");
      const pendingBefore = (await followUpsOf(tx, 142)).filter((f) => f.status === "pending").length;
      expect(pendingBefore).toBeGreaterThan(0);
      await as(tx, manager, (inner, audit) =>
        moveOrder(
          inner,
          audit,
          new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() }),
          manager,
          {
            orderNumber: "#0142",
            draft: { from: "quote_sent", to: "visit_scheduled" },
          },
        ),
      );
      expect((await followUpsOf(tx, 142)).filter((f) => f.status === "pending")).toEqual([]);
      const [order] = await rows<{ id: string }>(tx, sql`select id from orders where number = 142`);
      const summaries = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${order!.id} order by seq`,
      );
      expect(summaries.map((s) => s.summary_ru)).toContain(
        `Напоминания по заказу #0142 отменены (${pendingBefore}): заказ перенесён в «Выезд назначен»`,
      );

      const [anyFollowUp] = await followUpsOf(tx, 143);
      expect(
        await code(
          as(tx, w.installerA, (inner, audit) => openFollowUp(inner, audit, w.installerA, anyFollowUp!.id)),
        ),
      ).toBe("FORBIDDEN");
    });
  });

  it("a newer quote sent for the order replaces the reminders of the earlier one", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const pendingBefore = (await followUpsOf(tx, 142)).filter((f) => f.status === "pending");
      expect(pendingBefore.length).toBeGreaterThan(0);
      const [order] = await rows<{ id: string }>(tx, sql`select id from orders where number = 142`);
      const [newer] = await rows<{ id: string }>(
        tx,
        sql`insert into quotes (order_id, price_step_id, modifiers, subtotal_cents, modifiers_cents,
                                travel_fee_cents, total_cents, target_ok, created_by)
            select order_id, price_step_id, modifiers, subtotal_cents, modifiers_cents,
                   travel_fee_cents, total_cents, target_ok, created_by
              from quotes where order_id = ${order!.id} order by created_at desc limit 1
            returning id`,
      );
      const sentAt = new Date("2026-12-21T13:00:00Z");
      const planned = await as(tx, owner, (inner, audit) =>
        // As `sendQuote` calls it: inside the sender's transaction, in the owner's row scope.
        asOwner(inner, () =>
          planFollowUps(inner, audit, { id: newer!.id, orderId: order!.id, orderNumber: 142 }, sentAt),
        ),
      );
      expect(planned.map((p) => p.kind).sort()).toEqual(["retorno_24h", "ultimo_72h"]);
      const now = await rows<{ quote_id: string; status: string }>(
        tx,
        sql`select f.quote_id, f.status from follow_ups f join quotes q on q.id = f.quote_id
            where q.order_id = ${order!.id} and f.status = 'pending'`,
      );
      expect(now.map((f) => f.quote_id)).toEqual([newer!.id, newer!.id]);
    });
  });

  it("skips the holidays of the order's own city (C-02)", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const [order] = await rows<{ id: string }>(tx, sql`select id from orders where number = 142`);
      // Wednesday 1 September 2027 at 10:00; Thursday is Blumenau's own holiday, Saturday closes at 12:00.
      const sentAt = new Date("2027-09-01T13:00:00Z");
      const plan = async (city: string) => {
        const [quote] = await rows<{ id: string }>(
          tx,
          sql`with moved as (update orders set city_id = (select id from cities where slug = ${city})
                              where id = ${order!.id})
              insert into quotes (order_id, price_step_id, modifiers, subtotal_cents, modifiers_cents,
                                  travel_fee_cents, total_cents, target_ok, created_by)
              select order_id, price_step_id, modifiers, subtotal_cents, modifiers_cents,
                     travel_fee_cents, total_cents, target_ok, created_by
                from quotes where order_id = ${order!.id} order by created_at desc limit 1
              returning id`,
        );
        const planned = await as(tx, owner, (inner, audit) =>
          asOwner(inner, () =>
            planFollowUps(inner, audit, { id: quote!.id, orderId: order!.id, orderNumber: 142 }, sentAt),
          ),
        );
        return Object.fromEntries(planned.map((p) => [p.kind, p.dueAt.toISOString()]));
      };
      expect(await plan("blumenau")).toEqual({
        retorno_24h: "2027-09-03T11:00:00.000Z",
        ultimo_72h: "2027-09-04T13:00:00.000Z",
      });
      expect(await plan("balneario-camboriu")).toEqual({
        retorno_24h: "2027-09-02T13:00:00.000Z",
        ultimo_72h: "2027-09-04T13:00:00.000Z",
      });
    });
  });

  it("prepares no chat for a client erased under LGPD", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const pending = (await followUpsOf(tx, 143)).find((f) => f.status === "pending");
      await asOwner(tx, () =>
        tx.execute(
          sql`update clients set deleted_at = now() where id = (select client_id from orders where number = 143)`,
        ),
      );
      expect(
        await code(as(tx, owner, (inner, audit) => openFollowUp(inner, audit, owner, pending!.id))),
      ).toBe("NOT_FOUND");
    });
  });
});
