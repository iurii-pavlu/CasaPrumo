import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { systemContext, withAudit } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { bookPix } from "@/server/payments/booking";
import { ManualPaymentError, recordManualPayment } from "@/server/payments/manual";
import { matchUnmatchedPix, PixMatchError } from "@/server/payments/match";
import {
  cancelPartnerCommission,
  CommissionError,
  correctPartnerCommission,
  payPartnerCommissions,
  undoPartnerPayout,
} from "@/server/partners/commissions";
import { localDate } from "@/server/repositories/db/shared";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";

// B-42 under real concurrency: two owner tabs pay the same partner commission at
// the same moment, or one pays while the other cancels, or two undo the same
// payout. Each request is its own committed transaction on the app login, so
// only the row locks keep the books right: one wins, the other is refused, and
// exactly one ledger expense (or none) is left. B-42e: the rest of an order
// marked paid by hand, paid twice at once, by hand against the inbox, or
// against a cancel or payout of the accrual, tops up once and never a
// cancelled accrual. A scratch database, dropped at the end, because these
// transactions commit.

const name = `casaprumo_b42_${randomBytes(4).toString("hex")}`;
const scratchUrl = (base: string) => {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
};

const ownerPool = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let scratchOwner: pg.Pool;
let scratchApp: pg.Pool;

let ownerId = "";
let partnerId = "";
let clientId = "";
let cityId = "";

beforeAll(async () => {
  await ownerPool.query(`create database ${name}`);
  scratchOwner = new pg.Pool({ connectionString: scratchUrl(databaseUrl()), max: 2 });
  scratchOwner.on("error", () => {});
  const owner = drizzle({ client: scratchOwner, schema });
  await migrate(owner, { migrationsFolder: "drizzle" });
  await owner.transaction(async (tx) => {
    await seedDemo(tx);
    ownerId = (
      await tx.execute<{ id: string }>(
        sql`insert into users (name, email, role, status) values ('Dona Paralela', 'dona.paralela@test.example', 'owner', 'active') returning id`,
      )
    ).rows[0]!.id;
    partnerId = (
      await tx.execute<{ id: string }>(
        sql`insert into partners (name, type, status, commission_bp, b2b_prices, contract_since)
            values ('Estúdio Paralelo', 'designer', 'active', 1000, false, '2026-01-01') returning id`,
      )
    ).rows[0]!.id;
    const [client] = (
      await tx.execute<{ id: string; city_id: string }>(
        sql`select id, city_id from clients where city_id is not null order by name limit 1`,
      )
    ).rows;
    clientId = client!.id;
    cityId = client!.city_id;
    await tx.execute(sql`update clients set partner_id = ${partnerId} where id = ${clientId}`);
  });
  scratchApp = new pg.Pool({ connectionString: scratchUrl(appDatabaseUrl()), max: 8 });
  scratchApp.on("error", () => {});
}, 120_000);

afterAll(async () => {
  await scratchApp?.end();
  await scratchOwner?.end();
  await ownerPool.query(`drop database if exists ${name} with (force)`);
  await ownerPool.end();
});

/** An order of the partner's client with an accrued R$ 45,00 commission (how it was paid does not matter here). */
async function accruedCommission(): Promise<string> {
  const { rows: orders } = await scratchOwner.query<{ id: string }>(
    `insert into orders (client_id, city_id, title, status, final_amount_cents)
     values ($1, $2, 'Persiana no escritório', 'awaiting_payment', 45000) returning id`,
    [clientId, cityId],
  );
  const { rows } = await scratchOwner.query<{ id: string }>(
    `insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents)
     values ($1, $2, 45000, 1000, 4500) returning id`,
    [partnerId, orders[0]!.id],
  );
  return rows[0]!.id;
}

const ctx = { actorType: "user", actorRole: "owner", channel: "web" } as const;

const outcome = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof CommissionError) return error.code;
    if (error instanceof ManualPaymentError) return error.code;
    if (error instanceof PixMatchError) return error.code;
    throw error;
  }
};

const pay = (commissionId: string, method = "pix") =>
  withAudit(drizzle({ client: scratchApp, schema }), { ...ctx, actorId: ownerId }, (tx, audit) =>
    payPartnerCommissions(tx, audit, ownerId, {
      partnerId,
      commissionIds: [commissionId],
      expectedTotalCents: 4_500,
      method,
      paidOn: localDate(new Date()),
    }),
  );

const statusOf = async (commissionId: string) =>
  (
    await scratchOwner.query<{ status: string }>(`select status from partner_commissions where id = $1`, [
      commissionId,
    ])
  ).rows[0]!.status;

/** Live payout expenses in the books. */
const payoutExpenses = async () =>
  Number(
    (
      await scratchOwner.query<{ n: string }>(
        `select count(*) as n from ledger_entries where deleted_at is null and category = 'payouts'`,
      )
    ).rows[0]!.n,
  );

describe("partner commission payouts under concurrent requests (B-42)", () => {
  it("two payouts of the same commission at once: one pays with one expense, the other is refused", async () => {
    const before = await payoutExpenses();
    const commission = await accruedCommission();
    const results = await Promise.all([pay(commission, "pix"), pay(commission, "cash")].map(outcome));
    expect(results.sort()).toEqual(["NOT_ACCRUED", "saved"]);
    expect(await statusOf(commission)).toBe("paid");
    const after = await payoutExpenses();
    expect(after - before).toBe(1);
  });

  it("a payout and a cancel of the same commission at once: exactly one of them happens", async () => {
    const before = await payoutExpenses();
    const commission = await accruedCommission();
    const cancel = withAudit(
      drizzle({ client: scratchApp, schema }),
      { ...ctx, actorId: ownerId },
      (tx, audit) =>
        cancelPartnerCommission(tx, audit, ownerId, { commissionId: commission, reason: "Pedido devolvido" }),
    );
    const results = await Promise.all([outcome(pay(commission)), outcome(cancel)]);
    expect(results.filter((r) => r === "saved")).toHaveLength(1);
    expect(results.filter((r) => r === "NOT_ACCRUED")).toHaveLength(1);
    const status = await statusOf(commission);
    const after = await payoutExpenses();
    // Paid → one expense; cancelled → none.
    expect(after - before).toBe(status === "paid" ? 1 : 0);
    expect(["paid", "cancelled"]).toContain(status);
  });

  it("two undos of the same payout at once: one undoes it, the other is refused", async () => {
    const commission = await accruedCommission();
    const payout = await pay(commission);
    const undo = () =>
      withAudit(drizzle({ client: scratchApp, schema }), { ...ctx, actorId: ownerId }, (tx, audit) =>
        undoPartnerPayout(tx, audit, ownerId, {
          ledgerEntryId: payout.ledgerEntryId,
          reason: "Pix devolvido",
        }),
      );
    const results = await Promise.all([outcome(undo()), outcome(undo())]);
    expect(results.sort()).toEqual(["NOT_ACCRUED", "saved"]);
    const { rows } = await scratchOwner.query<{ status: string; deleted: boolean; undos: string }>(
      `select (select status from partner_commissions where id = $1) as status,
              (select deleted_at is not null from ledger_entries where id = $2) as deleted,
              (select count(*) from audit_events where entity_id = $2::text and action = 'delete') as undos`,
      [commission, payout.ledgerEntryId],
    );
    expect(rows[0]).toEqual({ status: "accrued", deleted: true, undos: "1" });
  });

  describe("corrections (B-42d)", () => {
    const correct = (commissionId: string, amountCents: number, expectedOrderTotalCents: number) =>
      withAudit(drizzle({ client: scratchApp, schema }), { ...ctx, actorId: ownerId }, (tx, audit) =>
        correctPartnerCommission(tx, audit, ownerId, {
          commissionId,
          amountCents,
          reason: "Acordo com o parceiro",
          expectedOrderTotalCents,
        }),
      );
    /** The order's rows, oldest first: kind, amount, status. */
    const rowsOf = async (commissionId: string) =>
      (
        await scratchOwner.query<{ kind: string; amount: string; status: string }>(
          `select kind, amount_cents::text as amount, status from partner_commissions
           where order_id = (select order_id from partner_commissions where id = $1)
           order by created_at, kind`,
          [commissionId],
        )
      ).rows.map((r) => [r.kind, Number(r.amount), r.status]);
    const liveTotal = async (commissionId: string) =>
      (await rowsOf(commissionId))
        .filter(([, , status]) => status !== "cancelled")
        .reduce((sum, [, amount]) => sum + (amount as number), 0);

    it("two reductions at once that together would go below zero: one is saved, the other refused", async () => {
      const commission = await accruedCommission();
      const results = await Promise.all(
        [correct(commission, -3_000, 4_500), correct(commission, -3_000, 4_500)].map(outcome),
      );
      expect(results.filter((r) => r === "saved")).toHaveLength(1);
      expect(results.filter((r) => r === "STALE" || r === "INVALID")).toHaveLength(1);
      expect(await liveTotal(commission)).toBe(1_500);
    });

    it("a correction and a payout at once: both are saved, the payout pays what it showed", async () => {
      const before = await payoutExpenses();
      const commission = await accruedCommission();
      const results = await Promise.all([
        outcome(pay(commission)),
        outcome(correct(commission, 1_000, 4_500)),
      ]);
      expect(results).toEqual(["saved", "saved"]);
      expect(await rowsOf(commission)).toEqual([
        ["accrual", 4_500, "paid"],
        ["correction", 1_000, "accrued"],
      ]);
      expect((await payoutExpenses()) - before).toBe(1);
    });

    it("a correction and an undo of the payout at once: both are saved, nothing is lost", async () => {
      const commission = await accruedCommission();
      const payout = await pay(commission);
      const undo = withAudit(
        drizzle({ client: scratchApp, schema }),
        { ...ctx, actorId: ownerId },
        (tx, audit) =>
          undoPartnerPayout(tx, audit, ownerId, {
            ledgerEntryId: payout.ledgerEntryId,
            reason: "Pix devolvido",
          }),
      );
      const results = await Promise.all([outcome(undo), outcome(correct(commission, -1_000, 4_500))]);
      expect(results).toEqual(["saved", "saved"]);
      expect(await rowsOf(commission)).toEqual([
        ["accrual", 4_500, "accrued"],
        ["correction", -1_000, "accrued"],
      ]);
      const { rows } = await scratchOwner.query<{ deleted: boolean }>(
        `select deleted_at is not null as deleted from ledger_entries where id = $1`,
        [payout.ledgerEntryId],
      );
      expect(rows[0]).toEqual({ deleted: true });
    });

    it("a correction and a cancel of its accrual at once: exactly one of them happens", async () => {
      const commission = await accruedCommission();
      const cancel = withAudit(
        drizzle({ client: scratchApp, schema }),
        { ...ctx, actorId: ownerId },
        (tx, audit) =>
          cancelPartnerCommission(tx, audit, ownerId, {
            commissionId: commission,
            reason: "Pedido devolvido",
          }),
      );
      const [cancelled, corrected] = await Promise.all([
        outcome(cancel),
        outcome(correct(commission, 1_000, 4_500)),
      ]);
      expect([cancelled, corrected].filter((r) => r === "saved")).toHaveLength(1);
      if (cancelled === "saved") {
        expect(corrected).toBe("NOT_ACCRUED");
        expect(await rowsOf(commission)).toEqual([["accrual", 4_500, "cancelled"]]);
      } else {
        expect(cancelled).toBe("INVALID");
        expect(await rowsOf(commission)).toEqual([
          ["accrual", 4_500, "accrued"],
          ["correction", 1_000, "accrued"],
        ]);
      }
    });
  });

  describe("money after a hand-marked paid order (B-42e)", () => {
    /** Marked paid by hand with R$ 200,00 of R$ 450,00 received; its R$ 20,00 accrual (10 %). */
    async function lateOrder(): Promise<{ orderId: string; accrualId: string }> {
      const { rows: orders } = await scratchOwner.query<{ id: string }>(
        `insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at, paid_override_by, paid_override_reason)
         values ($1, $2, 'Cortina na sala', 'paid', 45000, now(), $3, 'Cliente paga o resto depois') returning id`,
        [clientId, cityId, ownerId],
      );
      const orderId = orders[0]!.id;
      await scratchOwner.query(
        `insert into payments (order_id, method, amount_cents, status, paid_at, recorded_by, raw_ref)
         values ($1, 'cash', 20000, 'confirmed', now(), $2, 'manual')`,
        [orderId, ownerId],
      );
      const { rows } = await scratchOwner.query<{ id: string }>(
        `insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents)
         values ($1, $2, 20000, 1000, 2000) returning id`,
        [partnerId, orderId],
      );
      return { orderId, accrualId: rows[0]!.id };
    }

    const bank = () => new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
    const payLate = (orderId: string, amount: string, expectedDueCents: number) =>
      withAudit(drizzle({ client: scratchApp, schema }), { ...ctx, actorId: ownerId }, (tx, audit) =>
        recordManualPayment(tx, audit, bank(), ownerId, {
          orderId,
          draft: { method: "cash", amount, date: localDate(new Date()), note: "" },
          expectedDueCents,
        }),
      );
    const kindsOf = async (orderId: string) =>
      (
        await scratchOwner.query<{ kind: string; amount: string; status: string }>(
          `select kind, amount_cents::text as amount, status from partner_commissions
           where order_id = $1 order by created_at, kind`,
          [orderId],
        )
      ).rows.map((r) => [r.kind, Number(r.amount), r.status]);
    const paymentsOf = async (orderId: string) =>
      Number(
        (
          await scratchOwner.query<{ n: string }>(
            `select count(*)::text as n from payments where order_id = $1 and status = 'confirmed'`,
            [orderId],
          )
        ).rows[0]!.n,
      );

    it("the same payment tapped twice at once: one is saved with one top-up, the other is refused", async () => {
      const { orderId } = await lateOrder();
      const results = await Promise.all([
        outcome(payLate(orderId, "100", 25_000)),
        outcome(payLate(orderId, "100", 25_000)),
      ]);
      expect(results.sort()).toEqual(["STALE", "saved"]);
      expect(await paymentsOf(orderId)).toBe(2);
      expect(await kindsOf(orderId)).toEqual([
        ["accrual", 2_000, "accrued"],
        ["top_up", 1_000, "accrued"],
      ]);
      // The rest completes it, twice at once: one clears the mark, the other finds nothing left to take.
      const last = await Promise.all([
        outcome(payLate(orderId, "150", 15_000)),
        outcome(payLate(orderId, "150", 15_000)),
      ]);
      expect(last.sort()).toEqual(["NOT_PAYABLE", "saved"]);
      expect((await kindsOf(orderId)).map((k) => k[1])).toEqual([2_000, 1_000, 1_500]);
      const { rows } = await scratchOwner.query(
        `select 1 from orders where id = $1 and status = 'paid' and paid_override_by is null`,
        [orderId],
      );
      expect(rows).toHaveLength(1);
    });

    it("a payment by hand and a Pix from the inbox at once: one is taken, the other is refused, one top-up", async () => {
      const { orderId } = await lateOrder();
      const booked = await bookPix(
        drizzle({ client: scratchApp, schema }),
        systemContext("webhook"),
        {
          e2eId: `E00000000202612220400RACE${randomBytes(4).toString("hex").slice(0, 7).toUpperCase()}`,
          txid: null,
          amountCents: 10_000,
          paidAt: new Date(),
          pixKey: "mock-pix-key@casaprumo.invalid",
          payerInfo: null,
          payerNameMasked: "Joana S.",
          refunds: [],
        },
        { provider: "mock", source: "webhook" },
      );
      if (booked.kind !== "unmatched") throw new Error("expected an unmatched Pix");
      const { rows: inbox } = await scratchOwner.query<{ id: string }>(
        `select id from unmatched_payments where payment_id = $1`,
        [booked.paymentId],
      );
      const match = withAudit(
        drizzle({ client: scratchApp, schema }),
        { ...ctx, actorId: ownerId },
        (tx, audit) =>
          matchUnmatchedPix(tx, audit, bank(), ownerId, {
            unmatchedId: inbox[0]!.id,
            orderId,
            expectedDueCents: 25_000,
          }),
      );
      const results = await Promise.all([outcome(match), outcome(payLate(orderId, "150", 25_000))]);
      expect(results.filter((r) => r === "saved")).toHaveLength(1);
      expect(results.filter((r) => r === "STALE")).toHaveLength(1);
      const tops = (await kindsOf(orderId)).filter((k) => k[0] === "top_up");
      expect(tops).toHaveLength(1);
      expect(tops[0]![1]).toBe(results[0] === "saved" ? 1_000 : 1_500);
    });

    it("a payment and a cancel of the accrual at once: never a live top-up on a cancelled accrual", async () => {
      const { orderId, accrualId } = await lateOrder();
      const cancel = withAudit(
        drizzle({ client: scratchApp, schema }),
        { ...ctx, actorId: ownerId },
        (tx, audit) =>
          cancelPartnerCommission(tx, audit, ownerId, {
            commissionId: accrualId,
            reason: "Acordo com o parceiro",
          }),
      );
      const [paid, cancelled] = await Promise.all([
        outcome(payLate(orderId, "100", 25_000)),
        outcome(cancel),
      ]);
      expect(paid).toBe("saved");
      if (cancelled === "saved") expect(await kindsOf(orderId)).toEqual([["accrual", 2_000, "cancelled"]]);
      else {
        expect(cancelled).toBe("INVALID");
        expect(await kindsOf(orderId)).toEqual([
          ["accrual", 2_000, "accrued"],
          ["top_up", 1_000, "accrued"],
        ]);
      }
    });

    it("a payment and a correction of the accrual at once, many rounds: the payment is always saved, never a database error", async () => {
      for (let round = 0; round < 25; round += 1) {
        const { orderId, accrualId } = await lateOrder();
        const correction = withAudit(
          drizzle({ client: scratchApp, schema }),
          { ...ctx, actorId: ownerId },
          async (tx, audit) => {
            // Varying head starts, so either side can take its first lock first.
            await new Promise((r) => setTimeout(r, round % 5));
            return correctPartnerCommission(tx, audit, ownerId, {
              commissionId: accrualId,
              amountCents: 500,
              reason: "Bônus combinado",
              expectedOrderTotalCents: 2_000,
            });
          },
        );
        const results = await Promise.all([outcome(payLate(orderId, "100", 25_000)), outcome(correction)]);
        expect(results[0]).toBe("saved");
        expect(["saved", "STALE"]).toContain(results[1]);
        const rows = await kindsOf(orderId);
        // The top-up never counts corrections: R$ 10,00 on the R$ 100,00, whichever came first.
        expect(rows.filter((r) => r[0] === "top_up")).toEqual([["top_up", 1_000, "accrued"]]);
        expect(rows.filter((r) => r[0] === "correction")).toHaveLength(results[1] === "saved" ? 1 : 0);
      }
    }, 60_000);

    it("a payment and a cancel of a correction at once, many rounds: both are saved", async () => {
      for (let round = 0; round < 15; round += 1) {
        const { orderId } = await lateOrder();
        const { rows } = await scratchOwner.query<{ id: string }>(
          `insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, kind, reason)
           values ($1, $2, 20000, 1000, 300, 'correction', 'Bônus combinado') returning id`,
          [partnerId, orderId],
        );
        const cancel = withAudit(
          drizzle({ client: scratchApp, schema }),
          { ...ctx, actorId: ownerId },
          async (tx, audit) => {
            await new Promise((r) => setTimeout(r, round % 4));
            return cancelPartnerCommission(tx, audit, ownerId, {
              commissionId: rows[0]!.id,
              reason: "Acordo desfeito",
            });
          },
        );
        const results = await Promise.all([outcome(payLate(orderId, "100", 25_000)), outcome(cancel)]);
        expect(results).toEqual(["saved", "saved"]);
      }
    }, 60_000);

    it("a payment and a payout of the accrual at once: both are saved, the top-up waits for the next payout", async () => {
      const { orderId, accrualId } = await lateOrder();
      const payout = withAudit(
        drizzle({ client: scratchApp, schema }),
        { ...ctx, actorId: ownerId },
        (tx, audit) =>
          payPartnerCommissions(tx, audit, ownerId, {
            partnerId,
            commissionIds: [accrualId],
            expectedTotalCents: 2_000,
            method: "pix",
            paidOn: localDate(new Date()),
          }),
      );
      const results = await Promise.all([outcome(payLate(orderId, "100", 25_000)), outcome(payout)]);
      expect(results).toEqual(["saved", "saved"]);
      expect(await kindsOf(orderId)).toEqual([
        ["accrual", 2_000, "paid"],
        ["top_up", 1_000, "accrued"],
      ]);
    });
  });
});
