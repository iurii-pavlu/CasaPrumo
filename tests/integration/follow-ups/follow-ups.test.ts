import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { FollowUpError, markClientReplied, openFollowUp } from "@/server/follow-ups/service";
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
});
