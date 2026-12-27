import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { answerCase, CaseError, openCase, resolveCase } from "@/server/cases/service";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { loadOrdersData } from "@/server/repositories/db/orders";
import { asOwner, inWorld, readyToFinish, run, type World } from "../installer/world";

// B-20 on a real PostgreSQL, as the app role with row-level security: the owner
// or a manager opens a complaint or a warranty case on an order whose work was
// done, with the answer time of `cases.rules`; «Написать в WhatsApp» moves it to
// in progress and «Закрыть кейс» closes it with its resolution. Every change has
// its journal entry and the screen's timeline; a refused change writes nothing.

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
) => withAudit(tx, { actorType: "user", actorId, actorRole: "owner", channel: "web" }, work);

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof CaseError) return error.code;
    throw error;
  }
};

/** Finishes A's job: the order then waits for its money, so its work was done. */
async function doneOrderA(tx: DbExecutor, w: World) {
  await readyToFinish(tx, w.installerA, w.jobA);
  await run(
    tx,
    w.installerA,
    w.jobA,
    { type: "finish" },
    undefined,
    new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() }),
  );
  const [order] = await rows<{ number: number }>(tx, sql`select number from orders where id = ${w.orderA}`);
  return `#${String(order!.number).padStart(4, "0")}`;
}

const counts = (tx: DbExecutor) =>
  rows<{ cases: string; audit: string }>(
    tx,
    sql`select (select count(*) from cases) as cases, (select count(*) from audit_events) as audit`,
  ).then((r) => r[0]);

// A Monday, so the 24 h answer time meets no closed day (C-02).
const at = new Date("2026-12-21T15:00:00Z");
const later = (hours: number) => new Date(at.getTime() + hours * 3_600_000);

describe("cases (B-20)", () => {
  it("opens with the answer time, answers, closes; journal and timeline follow", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const number = await doneOrderA(tx, w);

      const opened = await as(tx, manager, (inner, audit) =>
        openCase(
          inner,
          audit,
          manager,
          { orderNumber: number, draft: { type: "complaint", description: "Штора задевает подоконник" } },
          at,
        ),
      );
      expect(opened).toMatchObject({ status: "open", ownerId: manager });
      const [row] = await rows<{
        sla_due_at: Date;
        owner_id: string;
        created_by: string;
        description: string;
      }>(tx, sql`select sla_due_at, owner_id, created_by, description from cases where id = ${opened.id}`);
      expect(new Date(row!.sla_due_at).toISOString()).toBe(later(24).toISOString());
      expect(row).toMatchObject({
        owner_id: manager,
        created_by: manager,
        description: "Штора задевает подоконник",
      });

      // One open case per order and type: a double tap opens one; a warranty case is another.
      expect(
        await code(
          as(tx, owner, (inner, audit) =>
            openCase(
              inner,
              audit,
              owner,
              { orderNumber: number, draft: { type: "complaint", description: "de novo" } },
              at,
            ),
          ),
        ),
      ).toBe("ALREADY_OPEN");
      const warranty = await as(tx, owner, (inner, audit) =>
        openCase(
          inner,
          audit,
          owner,
          { orderNumber: number, draft: { type: "warranty", description: "Ручка карниза" } },
          at,
        ),
      );
      expect(warranty.status).toBe("open");

      // The client gets the WhatsApp message: the case is in progress; an older version is refused.
      const answered = await as(tx, owner, (inner, audit) =>
        answerCase(inner, audit, owner, { caseId: opened.id, version: opened.version }, later(2)),
      );
      expect(answered.status).toBe("in_progress");
      expect(answered.version).not.toBe(opened.version);
      expect(
        await code(
          as(tx, owner, (inner, audit) =>
            answerCase(inner, audit, owner, { caseId: opened.id, version: opened.version }, later(3)),
          ),
        ),
      ).toBe("STALE");

      expect(
        await code(
          as(tx, owner, (inner, audit) =>
            resolveCase(
              inner,
              audit,
              owner,
              { caseId: opened.id, version: answered.version, resolution: "ok" },
              later(4),
            ),
          ),
        ),
      ).toBe("INVALID");
      const closed = await as(tx, owner, (inner, audit) =>
        resolveCase(
          inner,
          audit,
          owner,
          { caseId: opened.id, version: answered.version, resolution: "Перевесили карниз на 3 см выше" },
          later(30),
        ),
      );
      expect(closed.status).toBe("resolved");
      expect(
        await code(
          as(tx, owner, (inner, audit) =>
            answerCase(inner, audit, owner, { caseId: opened.id, version: closed.version }, later(31)),
          ),
        ),
      ).toBe("ALREADY_RESOLVED");

      const journal = await rows<{ action: string; summary_ru: string }>(
        tx,
        sql`select action, summary_ru from audit_events where entity_type = 'case' and entity_id = ${opened.id} order by seq`,
      );
      expect(journal.map((e) => e.action)).toEqual(["create", "send_prepared", "update"]);
      expect(journal[0]!.summary_ru).toMatch(
        /^Открыт кейс по заказу #\d{4}: жалоба, ответить до 21\.12 12:00$/,
      );
      // The client's words are never in the journal.
      expect(journal.map((e) => e.summary_ru).join(" ")).not.toContain("подоконник");

      const data = await loadOrdersData(tx);
      const shown = data.cases.find((c) => c.id === opened.id)!;
      expect(shown).toMatchObject({ status: "resolved", orderNumber: number, version: closed.version });
      expect(shown.timeline.map((e) => e.text.ru)).toEqual([
        "Открыт кейс: жалоба, ответить за 24 ч",
        "Отправлено сообщение клиенту в WhatsApp",
        "Кейс закрыт",
      ]);
    });
  });

  it("takes the answer time from cases.rules and stops on a setting that does not parse", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const number = await doneOrderA(tx, w);
      await rows(
        tx,
        sql`insert into settings (key, value, version, effective_from) values ('cases.rules', '{"complaintHours": 12, "warrantyHours": 48}', 900, '2020-01-01')`,
      );
      const opened = await as(tx, owner, (inner, audit) =>
        openCase(
          inner,
          audit,
          owner,
          { orderNumber: number, draft: { type: "warranty", description: "Ручка карниза" } },
          at,
        ),
      );
      const [row] = await rows<{ sla_due_at: Date }>(
        tx,
        sql`select sla_due_at from cases where id = ${opened.id}`,
      );
      expect(new Date(row!.sla_due_at).toISOString()).toBe(later(48).toISOString());

      await rows(
        tx,
        sql`insert into settings (key, value, version, effective_from) values ('cases.rules', '{"complaintHours": 0}', 901, '2020-01-02')`,
      );
      expect(
        await code(
          as(tx, owner, (inner, audit) =>
            openCase(
              inner,
              audit,
              owner,
              { orderNumber: number, draft: { type: "complaint", description: "Outra coisa" } },
              at,
            ),
          ),
        ),
      ).toBe("SETTINGS_INVALID");
    });
  });

  it("does not count closed days in the answer time (C-02)", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const orderLabel = await doneOrderA(tx, w);
      const open = (type: string, now: string) =>
        as(tx, owner, (inner, audit) =>
          openCase(
            inner,
            audit,
            owner,
            { orderNumber: orderLabel, draft: { type, description: "Штора задевает подоконник" } },
            new Date(now),
          ),
        );
      // Saturday 10:00: Sunday is not counted, so 24 h end on Monday at 10:00.
      expect((await open("complaint", "2027-08-28T13:00:00Z")).slaDueAt).toBe("2027-08-30T10:00:00-03:00");
      // Monday 6 September at 16:00, Independence Day on Tuesday: 72 h end on Friday.
      expect((await open("warranty", "2027-09-06T19:00:00Z")).slaDueAt).toBe("2027-09-10T16:00:00-03:00");
    });
  });

  it("refuses an order without finished work, an unknown order, a bad form and an installer; nothing is written", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const number = await doneOrderA(tx, w);
      const [b] = await rows<{ number: number }>(tx, sql`select number from orders where id = ${w.orderB}`);
      const before = await counts(tx);
      const open = (actor: string, orderNumber: string, type = "complaint", description = "Штора") =>
        code(
          as(tx, actor, (inner, audit) =>
            openCase(inner, audit, actor, { orderNumber, draft: { type, description } }, at),
          ),
        );
      expect(await open(owner, `#${String(b!.number).padStart(4, "0")}`)).toBe("NOT_ELIGIBLE");
      expect(await open(owner, "#9999")).toBe("NOT_FOUND");
      expect(await open(owner, "abc")).toBe("NOT_FOUND");
      expect(await open(owner, number, "refund")).toBe("INVALID");
      expect(await open(owner, number, "complaint", "x")).toBe("INVALID");
      expect(await open(w.installerA, number)).toBe("FORBIDDEN");
      expect(
        await code(
          as(tx, owner, (inner, audit) =>
            answerCase(
              inner,
              audit,
              owner,
              { caseId: "00000000-0000-4000-8000-000000000000", version: "x" },
              at,
            ),
          ),
        ),
      ).toBe("NOT_FOUND");
      expect(await counts(tx)).toEqual(before);
    });
  });
});
