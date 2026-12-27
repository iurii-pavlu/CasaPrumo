import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AgreementDraft } from "@/features/orders/agreement-form";
import { saoPauloDay } from "@/features/orders/agreement-form";
import { withAudit, type DbExecutor } from "@/server/audit";
import {
  AgreementError,
  agreeOrder,
  changeAgreedAmount,
  changeTeam,
  rescheduleVisit,
  type AmountChangeRequest,
  type RescheduleRequest,
  type TeamChangeRequest,
} from "@/server/orders/agreement";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { recordManualPayment } from "@/server/payments/manual";
import { localDate } from "@/server/repositories/db/shared";
import { rowScopeOf, setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { loadInstallerDay } from "@/server/installer/day";
import { asOwner, inWorld, readyToFinish, run, codeOf } from "../installer/world";

// B1a on a real PostgreSQL, as the app role with row-level security: the owner
// or a manager records what the client agreed to (the amount, the installers
// with their shares, the visit), so a real order reaches the phone, Finish and
// the Pix. Then the visit moves, the installers change while it has not
// started, and the amount changes until Finish. A refused step writes nothing.

const bank = () => new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const personOf = async (tx: DbExecutor, role: "owner" | "manager" | "accountant") => {
  const [found] = await rows<{ id: string }>(
    tx,
    sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
  );
  if (found) return found.id;
  return (
    await rows<{ id: string }>(
      tx,
      sql`insert into users (name, email, role, status) values ('Pessoa Teste', ${`${role}@test.example`}, ${role}, 'active') returning id`,
    )
  )[0]!.id;
};

const as = (actorId: string) => ({
  actorType: "user" as const,
  actorId,
  actorRole: "owner" as const,
  channel: "web" as const,
});

const agree = (tx: DbExecutor, actorId: string, orderNumber: string, draft: AgreementDraft, now?: Date) =>
  withAudit(tx, as(actorId), (inner, audit) =>
    agreeOrder(inner, audit, actorId, { orderNumber, draft }, now),
  );
const amount = (tx: DbExecutor, actorId: string, request: AmountChangeRequest) =>
  withAudit(tx, as(actorId), (inner, audit) => changeAgreedAmount(inner, audit, actorId, request));
const reschedule = (tx: DbExecutor, actorId: string, request: RescheduleRequest) =>
  withAudit(tx, as(actorId), (inner, audit) => rescheduleVisit(inner, audit, actorId, request));
const team = (tx: DbExecutor, actorId: string, request: TeamChangeRequest) =>
  withAudit(tx, as(actorId), (inner, audit) => changeTeam(inner, audit, actorId, request));

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof AgreementError) return error.code;
    throw error;
  }
};

const auditCount = (tx: DbExecutor) =>
  rows<{ n: string }>(tx, sql`select count(*) as n from audit_events`).then((r) => Number(r[0]!.n));

const today = () => saoPauloDay(new Date());

/** An order in «Смета отправлена» with a sent quote of `total`, and its pending follow-ups. */
async function quotedOrder(tx: DbExecutor, total: number) {
  const [order] = await rows<{ id: string; number: number }>(
    tx,
    sql`insert into orders (client_id, city_id, title, status)
        select c.id, c.city_id, 'Três persianas', 'quote_sent'
        from clients c where c.city_id is not null order by c.name limit 1
        returning id, number`,
  );
  const [quote] = await rows<{ id: string }>(
    tx,
    sql`insert into quotes (order_id, price_step_id, subtotal_cents, total_cents, sent_at, valid_until)
        select ${order!.id}, id, ${total}, ${total}, now() - interval '1 day', now() + interval '6 days'
        from price_steps order by name limit 1
        returning id`,
  );
  await rows(
    tx,
    sql`insert into follow_ups (quote_id, kind, due_at, status)
        values (${quote!.id}, 'retorno_24h', now() + interval '1 hour', 'pending')`,
  );
  return { id: order!.id, label: `#${String(order!.number).padStart(4, "0")}`, quoteId: quote!.id };
}

describe("«Клиент согласился» on the server (B1a)", () => {
  it("a manager agrees an order at its quote; the installer starts and finishes it and the Pix asks the agreed amount", async () => {
    await inWorld(async (tx, w) => {
      const manager = await personOf(tx, "manager");
      const order = await quotedOrder(tx, 150_528);
      const agreed = await agree(tx, manager, order.label, {
        quoteId: order.quoteId,
        amountCents: 150_528,
        team: [
          { userId: w.installerA, shareBp: 6_000 },
          { userId: w.installerB, shareBp: 4_000 },
        ],
        visitDate: today(),
        visitTime: "08:00",
        plannedMinutes: 120,
      });
      expect(agreed).toMatchObject({ status: "job_scheduled", amountCents: 150_528 });

      const [row] = await rows<{ status: string; final_amount_cents: string; scheduled_at: Date }>(
        tx,
        sql`select status, final_amount_cents, scheduled_at from orders where id = ${order.id}`,
      );
      expect(row).toMatchObject({ status: "job_scheduled", final_amount_cents: "150528" });
      expect(new Date(row!.scheduled_at).toISOString()).toBe(
        new Date(`${today()}T08:00:00-03:00`).toISOString(),
      );
      expect(
        await rows(
          tx,
          sql`select user_id, share_bp from order_installers where order_id = ${order.id} order by share_bp desc`,
        ),
      ).toEqual([
        { user_id: w.installerA, share_bp: 6_000 },
        { user_id: w.installerB, share_bp: 4_000 },
      ]);
      expect(
        await rows(tx, sql`select installer_id, planned_minutes from jobs where order_id = ${order.id}`),
      ).toEqual([{ installer_id: w.installerA, planned_minutes: 120 }]);
      // The quote is accepted in the same step (the price test counts it), and the journal says so.
      const [answered] = await rows<{ response: string; responded: boolean }>(
        tx,
        sql`select response, responded_at is not null as responded from quotes where id = ${order.quoteId}`,
      );
      expect(answered).toEqual({ response: "accepted", responded: true });
      const [diff] = await rows<{ diff: { after: { quoteResponse: unknown } } }>(
        tx,
        sql`select diff from audit_events where entity_id = ${order.id} and summary_ru like '%клиент согласился на%'`,
      );
      expect(diff!.diff.after.quoteResponse).toEqual({ before: null, after: "accepted" });
      // The client answered: the quote's reminder is no longer due; the funnel counts the agreement.
      expect(await rows(tx, sql`select status from follow_ups where quote_id = ${order.quoteId}`)).toEqual([
        { status: "cancelled" },
      ]);
      expect(
        await rows(
          tx,
          sql`select value_cents from metric_events where order_id = ${order.id} and stage = 'quote_accepted'`,
        ),
      ).toEqual([{ value_cents: "150528" }]);
      const summaries = (
        await rows<{ summary_ru: string }>(
          tx,
          sql`select summary_ru from audit_events where entity_id in (${order.id}, ${agreed.jobId}) order by seq`,
        )
      ).map((r) => r.summary_ru);
      const [nameA] = await rows<{ name: string }>(
        tx,
        sql`select name from users where id = ${w.installerA}`,
      );
      expect(summaries).toContain(
        `Заказ ${order.label}: клиент согласился на R$ 1.505,28 по смете. Мастера: ${nameA!.name} (60 %), Mestre Dois (40 %)`,
      );
      expect(summaries.some((s) => s.startsWith(`Выезд по заказу ${order.label}: `))).toBe(true);

      // The helper sees the visit read-only (owner's decision of 22/12/2026): on the phone's day as
      // a visit they help on, not as their own job, and the phone's steps stay with the lead.
      const helperDay = await withRowScope(
        tx,
        rowScopeOf({ role: "installer", personId: w.installerB }),
        (scoped) => loadInstallerDay(scoped, { personId: w.installerB, name: "Mestre Dois" }, new Date()),
      );
      expect(helperDay.jobs.map((j) => j.id)).not.toContain(agreed.jobId);
      expect(helperDay.helping).toEqual([
        expect.objectContaining({
          id: agreed.jobId,
          orderNumber: order.label,
          leadName: nameA!.name,
          time: "08:00",
        }),
      ]);
      expect(await codeOf(run(tx, w.installerB, agreed.jobId, { type: "start" }))).toBe("JOB_NOT_FOUND");
      // Another installer, not on the order, still sees nothing of it. The steps above left the
      // transaction under an installer's scope; only the owner or the server adds people (migration 0034).
      await setRowScope(tx, systemScope);
      const stranger = (
        await rows<{ id: string }>(
          tx,
          sql`insert into users (name, email, role, status) values ('Mestre Três', 'mestre.tres@test.example', 'installer', 'active') returning id`,
        )
      )[0]!.id;
      const strangerDay = await withRowScope(
        tx,
        rowScopeOf({ role: "installer", personId: stranger }),
        (scoped) => loadInstallerDay(scoped, { personId: stranger, name: "Mestre Três" }, new Date()),
      );
      expect(strangerDay.helping).toEqual([]);

      // The lead's phone takes the visit to Finish, and the Pix is for the agreed amount.
      await readyToFinish(tx, w.installerA, agreed.jobId);
      const done = await run(tx, w.installerA, agreed.jobId, { type: "finish" }, undefined, bank());
      expect(done.billing).toMatchObject({ amountCents: 150_528, totalCents: 150_528 });
    });
  });

  it("another amount, or no sent quote, needs a reason; the journal keeps it", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const order = await quotedOrder(tx, 45_000);
      const draft: AgreementDraft = {
        quoteId: order.quoteId,
        amountCents: 40_000,
        team: [{ userId: w.installerA, shareBp: 10_000 }],
        visitDate: today(),
        visitTime: "15:30",
      };
      const before = await auditCount(tx);
      expect(await code(agree(tx, owner, order.label, draft))).toBe("INVALID");
      expect(await auditCount(tx)).toBe(before);
      await agree(tx, owner, order.label, { ...draft, amountReason: "Desconto de Natal" });
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${order.id} and summary_ru like '%клиент согласился на%'`,
      );
      expect(entry!.summary_ru).toContain(
        "на R$ 400,00 вместо R$ 450,00 по смете. Причина: Desconto de Natal",
      );
      // An agreement at another amount still accepts the quote: the amount itself is on the order.
      expect(await rows(tx, sql`select response from quotes where id = ${order.quoteId}`)).toEqual([
        { response: "accepted" },
      ]);

      // A lead agreed by phone, with no quote in the app.
      const [lead] = await rows<{ number: number }>(
        tx,
        sql`insert into orders (client_id, city_id, title, status)
            select c.id, c.city_id, 'Varão', 'new_lead' from clients c where c.city_id is not null order by c.name limit 1
            returning number`,
      );
      const leadLabel = `#${String(lead!.number).padStart(4, "0")}`;
      const noQuote = { ...draft, quoteId: null, amountCents: 20_000 };
      expect(await code(agree(tx, owner, leadLabel, noQuote))).toBe("INVALID");
      // Without a sent quote there is no total a manager may agree at.
      const manager = await personOf(tx, "manager");
      expect(
        await code(agree(tx, manager, leadLabel, { ...noQuote, amountReason: "Combinado por telefone" })),
      ).toBe("OWNER_ONLY");
      expect(
        await agree(tx, owner, leadLabel, { ...noQuote, amountReason: "Combinado por telefone" }),
      ).toMatchObject({
        status: "job_scheduled",
      });
    });
  });

  it("refuses the wrong person, a changed quote, a closed order, a second agreement and someone who cannot take the visit", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const accountant = await personOf(tx, "accountant");
      const order = await quotedOrder(tx, 45_000);
      const draft: AgreementDraft = {
        quoteId: order.quoteId,
        amountCents: 45_000,
        team: [{ userId: w.installerA, shareBp: 10_000 }],
        visitDate: today(),
        visitTime: "10:00",
      };
      const before = await auditCount(tx);
      expect(await code(agree(tx, accountant, order.label, draft))).toBe("FORBIDDEN");
      expect(await code(agree(tx, w.installerA, order.label, draft))).toBe("FORBIDDEN");
      await rows(tx, sql`update users set status = 'inactive' where id = ${manager}`);
      expect(await code(agree(tx, manager, order.label, draft))).toBe("FORBIDDEN");
      await rows(tx, sql`update users set status = 'active' where id = ${manager}`);
      expect(await code(agree(tx, owner, "#9999", draft))).toBe("NOT_FOUND");
      // A manager agrees at the sent quote's total only; another amount is the owner's, with or
      // without a reason (owner's decision of 22/12/2026).
      expect(await code(agree(tx, manager, order.label, { ...draft, amountCents: 40_000 }))).toBe(
        "OWNER_ONLY",
      );
      expect(
        await code(
          agree(tx, manager, order.label, { ...draft, amountCents: 40_000, amountReason: "Desconto" }),
        ),
      ).toBe("OWNER_ONLY");
      expect(await code(agree(tx, owner, order.label, { ...draft, quoteId: null }))).toBe("QUOTE_CHANGED");
      expect(
        await code(agree(tx, owner, order.label, { ...draft, team: [{ userId: manager, shareBp: 10_000 }] })),
      ).toBe("INSTALLER_UNAVAILABLE");
      expect(
        await code(
          agree(tx, owner, order.label, {
            ...draft,
            visitDate: localDate(new Date(Date.now() - 2 * 86_400_000)),
          }),
        ),
      ).toBe("INVALID");
      expect(await auditCount(tx)).toBe(before);
      expect(await rows(tx, sql`select response from quotes where id = ${order.quoteId}`)).toEqual([
        { response: null },
      ]);

      await agree(tx, owner, order.label, draft);
      expect(await code(agree(tx, owner, order.label, draft))).toBe("ALREADY_AGREED");
      // The seeded order of installer A already has its amount and visit.
      const [seeded] = await rows<{ number: number }>(
        tx,
        sql`select number from orders where id = ${w.orderA}`,
      );
      expect(
        await code(
          agree(tx, owner, `#${String(seeded!.number).padStart(4, "0")}`, { ...draft, quoteId: null }),
        ),
      ).toBe("ALREADY_AGREED");
      const [lost] = await rows<{ number: number }>(
        tx,
        sql`insert into orders (client_id, city_id, title, status, lost_reason)
            select c.id, c.city_id, 'Varão', 'lost', 'too_expensive' from clients c where c.city_id is not null order by c.name limit 1
            returning number`,
      );
      expect(
        await code(
          agree(tx, owner, `#${String(lost!.number).padStart(4, "0")}`, {
            ...draft,
            quoteId: null,
            amountReason: "Voltou",
          }),
        ),
      ).toBe("NOT_ALLOWED");
    });
  });

  it("the amount changes until Finish, with a reason, never below the money already in", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const [a] = await rows<{ number: number }>(tx, sql`select number from orders where id = ${w.orderA}`);
      const label = `#${String(a!.number).padStart(4, "0")}`;
      const change = (over: Partial<AmountChangeRequest> = {}) =>
        amount(tx, owner, {
          orderNumber: label,
          expectedCents: 45_000,
          amountCents: 50_000,
          reason: "Mais um varão",
          ...over,
        });

      // An agreed amount is the owner's to change (owner's decision of 22/12/2026).
      expect(
        await code(
          amount(tx, manager, {
            orderNumber: label,
            expectedCents: 45_000,
            amountCents: 50_000,
            reason: "Mais um varão",
          }),
        ),
      ).toBe("OWNER_ONLY");
      expect(await code(change({ reason: "" }))).toBe("INVALID");
      expect(await code(change({ expectedCents: 40_000 }))).toBe("STALE");
      expect(await code(change({ amountCents: 45_000 }))).toBe("UNCHANGED");
      await withAudit(tx, as(owner), (inner, audit) =>
        recordManualPayment(inner, audit, bank(), owner, {
          orderId: w.orderA,
          draft: { method: "cash", amount: "300", date: localDate(new Date()), note: "" },
          expectedDueCents: 45_000,
        }),
      );
      expect(await code(change({ amountCents: 29_999 }))).toBe("BELOW_PAID");
      expect(await change()).toEqual({ orderNumber: label, amountCents: 50_000 });
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${w.orderA} order by seq desc limit 1`,
      );
      expect(entry!.summary_ru).toBe(`Заказ ${label}: сумма R$ 450,00 → R$ 500,00. Причина: Mais um varão`);

      // Started is still before Finish; after Finish the amount is the one the Pix asked.
      await readyToFinish(tx, w.installerA, w.jobA);
      expect(await change({ expectedCents: 50_000, amountCents: 55_000 })).toMatchObject({
        amountCents: 55_000,
      });
      const done = await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, bank());
      expect(done.billing).toMatchObject({ amountCents: 25_000, totalCents: 55_000 });
      expect(await code(change({ expectedCents: 55_000, amountCents: 60_000 }))).toBe("NOT_ALLOWED");
    });
  });

  it("the visit moves and changes hands until it starts; the old installer no longer sees it", async () => {
    await inWorld(async (tx, w) => {
      const manager = await personOf(tx, "manager");
      const [a] = await rows<{ number: number; scheduled_at: Date }>(
        tx,
        sql`select o.number, j.scheduled_at from orders o join jobs j on j.order_id = o.id where o.id = ${w.orderA}`,
      );
      const label = `#${String(a!.number).padStart(4, "0")}`;
      const shown = new Date(a!.scheduled_at).toISOString();

      const tomorrow = saoPauloDay(new Date(Date.now() + 86_400_000));
      expect(
        await code(
          reschedule(tx, manager, {
            orderNumber: label,
            expectedAt: null,
            visitDate: tomorrow,
            visitTime: "14:00",
          }),
        ),
      ).toBe("STALE");
      const moved = await reschedule(tx, manager, {
        orderNumber: label,
        expectedAt: shown,
        visitDate: tomorrow,
        visitTime: "14:00",
      });
      expect(moved.visitAt.toISOString()).toBe(new Date(`${tomorrow}T14:00:00-03:00`).toISOString());
      expect(
        await rows(
          tx,
          sql`select scheduled_at = ${moved.visitAt.toISOString()}::timestamptz as same from orders where id = ${w.orderA}`,
        ),
      ).toEqual([{ same: true }]);
      // A visit of tomorrow does not start today.
      expect(await codeOf(run(tx, w.installerA, w.jobA, { type: "start" }))).toBe("NOT_DUE_YET");
      expect(
        await code(
          reschedule(tx, manager, {
            orderNumber: label,
            expectedAt: moved.visitAt.toISOString(),
            visitDate: tomorrow,
            visitTime: "14:00",
          }),
        ),
      ).toBe("UNCHANGED");
      await reschedule(tx, manager, {
        orderNumber: label,
        expectedAt: moved.visitAt.toISOString(),
        visitDate: today(),
        visitTime: "07:00",
      });

      // Installer B takes the visit, A helps with 30 %.
      const was = [{ userId: w.installerA, shareBp: 10_000 }];
      const next = [
        { userId: w.installerB, shareBp: 7_000 },
        { userId: w.installerA, shareBp: 3_000 },
      ];
      expect(await code(team(tx, manager, { orderNumber: label, expected: next, team: was }))).toBe("STALE");
      expect(await code(team(tx, manager, { orderNumber: label, expected: was, team: was }))).toBe(
        "UNCHANGED",
      );
      await team(tx, manager, { orderNumber: label, expected: was, team: next });
      expect(await rows(tx, sql`select installer_id from jobs where id = ${w.jobA}`)).toEqual([
        { installer_id: w.installerB },
      ]);
      expect(await codeOf(run(tx, w.installerA, w.jobA, { type: "start" }))).toBe("JOB_NOT_FOUND");
      // Then A alone again: B leaves the order.
      await team(tx, manager, { orderNumber: label, expected: next, team: was });
      expect(await rows(tx, sql`select user_id from order_installers where order_id = ${w.orderA}`)).toEqual([
        { user_id: w.installerA },
      ]);

      // Once started, neither changes.
      await run(tx, w.installerA, w.jobA, { type: "start" });
      const startedAt = new Date(
        (
          await rows<{ scheduled_at: string }>(tx, sql`select scheduled_at from jobs where id = ${w.jobA}`)
        )[0]!.scheduled_at,
      ).toISOString();
      expect(
        await code(
          reschedule(tx, manager, {
            orderNumber: label,
            expectedAt: startedAt,
            visitDate: tomorrow,
            visitTime: "09:00",
          }),
        ),
      ).toBe("JOB_STARTED");
      expect(await code(team(tx, manager, { orderNumber: label, expected: was, team: next }))).toBe(
        "JOB_STARTED",
      );
    });
  });
});
