import { sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { packageContent } from "@/features/finance/accountant-package";
import { cashBalance, pnlTotals } from "@/features/finance/logic";
import { rolePermissionRows } from "@/lib/permissions";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { ledgerFile } from "@/server/exports/finance";
import { MemoryFileStorage } from "@/server/files";
import { createLedgerEntry } from "@/server/finance/ledger";
import { saveOpeningCash } from "@/server/finance/opening-cash";
import { intakeLead } from "@/server/leads/intake";
import { MARGIN_RULES_KEY } from "@/server/margin/rules";
import { MoveError, moveOrder } from "@/server/orders/moves";
import {
  CommissionError,
  correctPartnerCommission,
  payPartnerCommissions,
  undoPartnerPayout,
} from "@/server/partners/commissions";
import { centsToDecimal, createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { recordManualPayment } from "@/server/payments/manual";
import { matchUnmatchedPix } from "@/server/payments/match";
import { reconcileReceivedPix, reconcileWindow } from "@/server/payments/reconcile";
import type { ReceivedPix } from "@/server/payments/types";
import { receivePixWebhook } from "@/server/payments/webhook-intake";
import { QUOTE_RULES_KEY, saveOrderQuoteDraft, TRAVEL_KEY } from "@/server/quotes";
import { quoteLinkKey, type QuotePdfDeps } from "@/server/quotes/pdf";
import { sendQuote } from "@/server/quotes/send";
import { queryMetrics } from "@/server/reporting/metrics";
import { loadFinanceData } from "@/server/repositories/db/finance";
import { localDate } from "@/server/repositories/db/shared";
import { databaseUrl } from "../db/helpers";
import { readyToFinish, run } from "../installer/world";
import {
  BOOKS,
  EXPENSE,
  INVESTMENT,
  OPENING_CASH,
  ORDER_A,
  ORDER_B,
  ORDER_C,
  ORDER_D,
  PRICES,
  UNKNOWN_PIX,
} from "./money-path.fixture";

// B-47: the whole money path on a real PostgreSQL and the stand-in Banco Inter, as the app role with
// row-level security, on emptied tables (no demo seed), so every total is absolute and compared with
// the figures worked out by hand in ./money-path.fixture.ts: lead, quote, order, job, Pix charge,
// webhook (and its repeats), a lost webhook, partial and unmatched Pix, an order marked paid by hand,
// installer pay, partner commission with a correction and a payout, a cancelled order, a refund; then
// Finance, P&L, the exports, the agents' metrics and the bank must all say the same. Rolled back.
//
// One step has no service in the app yet and is written here with SQL (`agree`): the agreed amount,
// the installers and the visit of an order (docs/reviews/money-path-b.md, finding B1).

const SECRET = "test-webhook-secret-0123456789abcdef";
const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

/** Runs `fn` as the app role on emptied tables (the journal stays); always rolled back. */
async function onEmptyBooks(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows: tables } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (tables[0]?.list) await tx.execute(sql.raw(`truncate ${tables[0].list}`));
      await tx.execute(sql`set local role casaprumo_app`);
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

/** A query as the tables' owner, outside row-level security. */
async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  await tx.execute(sql`reset role`);
  try {
    return (await tx.execute<T>(query)).rows;
  } finally {
    await tx.execute(sql`set local role casaprumo_app`);
  }
}

const idOf = async (tx: DbExecutor, query: ReturnType<typeof sql>) =>
  (await rows<{ id: string }>(tx, query))[0]!.id;

/**
 * Runs the checks PostgreSQL keeps for COMMIT (an order's status against its money, migration 0006;
 * installer shares, 0004) now, because this transaction never commits.
 */
async function asIfCommitted(tx: DbExecutor) {
  await rows(tx, sql`set constraints all immediate`);
  await rows(tx, sql`set constraints all deferred`);
}

const ctx = (actorId: string): AuditContext => ({
  actorType: "user",
  actorId,
  actorRole: "owner",
  channel: "web",
});
const label = (n: number) => `#${String(n).padStart(4, "0")}`;
const reais = (cents: number) => centsToDecimal(cents).replace(".", ",");

async function people(tx: DbExecutor) {
  const user = (name: string, role: string) =>
    idOf(
      tx,
      sql`insert into users (name, email, role, status)
          values (${name}, ${`${name.toLowerCase().replace(/\W/g, ".")}@test.example`}, ${role}, 'active') returning id`,
    );
  return {
    owner: await user("Dona Teste", "owner"),
    manager: await user("Gerente Teste", "manager"),
    installer1: await user("Mestre Um", "installer"),
    installer2: await user("Mestre Dois", "installer"),
  };
}

/** City, price list, settings, pay models and the partner: what the fixture's comment lists. */
async function company(tx: DbExecutor, who: Awaited<ReturnType<typeof people>>) {
  await rows(tx, sql`insert into cities (code, slug, name) values ('BLU', 'blumenau', 'Blumenau')`);
  const service = (code: string, name: string, price: { base: number; consumables: number }) =>
    idOf(
      tx,
      sql`insert into services (code, name_ru, name_pt, pt_phrase, base_price_cents, b2b_price_cents, consumables_est_cents)
          values (${code}, ${name}, ${name}, ${name}, ${price.base}, ${price.base}, ${price.consumables}) returning id`,
    );
  const tv = await service("tv-teste", "Instalação de TV", PRICES.tv);
  const blind = await service("persiana-teste", "Instalação de persiana", PRICES.blind);
  await rows(
    tx,
    sql`insert into price_steps (code, name, multiplier_bp, active_from)
        values ('base', 'base', 10000, '2026-01-01'), ('plus20', 'plus20', 12000, '2026-01-01')`,
  );
  const setting = (key: string, value: unknown) =>
    rows(
      tx,
      sql`insert into settings (key, value, effective_from) values (${key}, ${JSON.stringify(value)}::jsonb, '2026-01-01')`,
    );
  await setting(QUOTE_RULES_KEY, {
    targetTicketCents: 75_000,
    highCeilingBp: PRICES.highCeilingBp,
    porcelainPerPointCents: PRICES.porcelainPerPoint,
    urgentBp: 2_500,
    validityDays: 7,
  });
  await setting(TRAVEL_KEY, { blumenau: { feeCents: PRICES.travelFee, costCents: PRICES.travelCost } });
  await setting(MARGIN_RULES_KEY, { defaultInstallerShareBp: 5_000, taxBp: PRICES.taxBp });
  const payModel = (userId: string, shareBp: number) =>
    rows(
      tx,
      sql`insert into pay_models (user_id, type, params, effective_from)
          values (${userId}, 'pct_of_job', ${JSON.stringify({ share_bp: shareBp })}::jsonb, '2026-01-01')`,
    );
  await payModel(who.installer1, PRICES.installer1Bp);
  await payModel(who.installer2, PRICES.installer2Bp);
  await tx.execute(sql`reset role`);
  await tx.insert(schema.rolePermissions).values(rolePermissionRows());
  await tx.execute(sql`set local role casaprumo_app`);
  const partner = await idOf(
    tx,
    sql`insert into partners (name, type, status, commission_bp, b2b_prices, contract_since)
        values ('Estúdio Teste', 'designer', 'active', ${PRICES.partnerBp}, false, '2026-01-01') returning id`,
  );
  return { tv, blind, partner };
}

/** Each inner transaction of `queryMetrics` is a savepoint undone after its answer (it changes the role). */
const UNDO = new Error("undone on purpose");
const inside = (tx: DbExecutor) => ({
  async transaction<T>(fn: (sp: DbExecutor) => Promise<T>): Promise<T> {
    let out: T | undefined;
    try {
      await tx.transaction(async (sp) => {
        out = await fn(sp);
        throw UNDO;
      });
    } catch (error) {
      if (error !== UNDO) throw error;
    }
    return out as T;
  },
});

const codeOf = async (work: Promise<unknown>) => {
  try {
    await work;
    return "saved";
  } catch (error) {
    if (error instanceof CommissionError || error instanceof MoveError) return error.code;
    throw error;
  }
};

describe("the whole money path (B-47)", () => {
  it("ends with the totals worked out by hand, the same in Finance, P&L, the exports, the agents' metrics and the bank", async () => {
    await onEmptyBooks(async (tx) => {
      const who = await people(tx);
      const { owner, installer1, installer2 } = who;
      const { tv, blind, partner } = await company(tx, who);
      const today = localDate(new Date());

      const store = createMemoryPixStore();
      const bank = new InterMockAdapter({ webhookSecret: SECRET, store });
      const storage = new MemoryFileStorage();
      const quotes: QuotePdfDeps = {
        db: tx,
        storage,
        linkKey: quoteLinkKey("integration-test-secret-that-is-long-enough-0123456789"),
        baseUrl: "https://app.test.example",
      };
      const asOwner = <T>(work: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>) =>
        withAudit(tx, ctx(owner), work);

      // ---- steps the panel has ----

      let phone = 0;
      /** A lead becomes an order, its quote is saved and sent. */
      const quoted = async (
        task: string,
        items: { serviceId: string; qty: number }[],
        extras: { step: "base" | "plus20"; highCeiling?: boolean; porcelainPoints?: number },
        total: number,
      ) => {
        phone += 1;
        const lead = await asOwner((inner, audit) =>
          intakeLead(inner, audit, owner, {
            phone: `4799000000${phone}`,
            name: `Cliente Exemplo ${phone}`,
            cityId: "blumenau",
            district: "Centro",
            task,
            source: "referral",
            campaignCode: "",
            consent: false,
          }),
        );
        const number = Number(lead.orderNumber.slice(1));
        const saved = await asOwner((inner, audit) =>
          saveOrderQuoteDraft(inner, audit, owner, {
            orderNumber: number,
            priceStep: extras.step,
            items,
            modifiers: {
              highCeiling: extras.highCeiling ?? false,
              porcelainPoints: extras.porcelainPoints ?? 0,
              urgent: false,
            },
          }),
        );
        expect(saved.totalCents, `quote of ${task}`).toBe(total);
        const sent = await sendQuote(quotes, ctx(owner), owner, number, {
          quoteId: saved.quoteId,
          totalCents: total,
        });
        expect(sent.totalCents).toBe(total);
        return { orderId: lead.orderId, clientId: lead.clientId, number, total };
      };
      type Order = Awaited<ReturnType<typeof quoted>>;

      const move = (order: Order, from: string, to: string, extra: object = {}) =>
        asOwner((inner, audit) =>
          moveOrder(inner, audit, bank, owner, {
            orderNumber: label(order.number),
            draft: { from, to, ...extra },
          }),
        );
      const receive = (order: Order, method: string, cents: number, due: number) =>
        asOwner((inner, audit) =>
          recordManualPayment(inner, audit, bank, owner, {
            orderId: order.orderId,
            draft: { method, amount: reais(cents), date: today, note: "" },
            expectedDueCents: due,
          }),
        );
      const finish = (jobId: string) => run(tx, installer1, jobId, { type: "finish" }, undefined, bank);
      const chargeOf = async (order: Order) => {
        const [charge] = await rows<{ txid: string; amount_cents: string }>(
          tx,
          sql`select txid, amount_cents from pix_charges where order_id = ${order.orderId} and status = 'active'`,
        );
        return charge ? { txid: charge.txid, cents: Number(charge.amount_cents) } : null;
      };
      const webhook = (body: string) =>
        receivePixWebhook(tx, bank, { body, providedSecret: SECRET, clientCertVerified: false });
      const statusOf = async (order: Order) =>
        (await rows<{ status: string }>(tx, sql`select status from orders where id = ${order.orderId}`))[0]!
          .status;
      /** The newest open Pix of the inbox, matched to `order`. */
      const match = async (order: Order, due: number) => {
        const unmatchedId = await idOf(
          tx,
          sql`select id from unmatched_payments where resolved_at is null order by id desc limit 1`,
        );
        return asOwner((inner, audit) =>
          matchUnmatchedPix(inner, audit, bank, owner, {
            unmatchedId,
            orderId: order.orderId,
            expectedDueCents: due,
          }),
        );
      };

      // ---- the step it does not have (finding B1) ----

      /** The client agreed: the order's amount is the quote's total, with its installers and today's visit. */
      const agree = async (order: Order, team: [string, number][]) => {
        await move(order, "quote_sent", "job_scheduled");
        await rows(
          tx,
          sql`update orders set final_amount_cents = ${order.total} where id = ${order.orderId}`,
        );
        for (const [userId, shareBp] of team)
          await rows(
            tx,
            sql`insert into order_installers (order_id, user_id, share_bp) values (${order.orderId}, ${userId}, ${shareBp})`,
          );
        return idOf(
          tx,
          sql`insert into jobs (order_id, installer_id, scheduled_at) values (${order.orderId}, ${team[0]![0]}, now()) returning id`,
        );
      };
      const broughtByPartner = (order: Order) =>
        rows(tx, sql`update clients set partner_id = ${partner} where id = ${order.clientId}`);

      await asOwner((inner, audit) =>
        saveOpeningCash(inner, audit, owner, {
          mode: "set",
          draft: { amount: reais(OPENING_CASH), on: today, reason: "" },
          confirmed: true,
          expected: null,
        }),
      );

      // ==== Order A: advance in cash, the rest by Pix, the webhook delivered three times ====
      const a = await quoted(
        "TV e três persianas",
        [
          { serviceId: tv, qty: 1 },
          { serviceId: blind, qty: 3 },
        ],
        { step: "plus20", highCeiling: true, porcelainPoints: 2 },
        ORDER_A.total,
      );
      await broughtByPartner(a);
      const jobA = await agree(a, [
        [installer1, 6_000],
        [installer2, 4_000],
      ]);
      const advance = await receive(a, "cash", ORDER_A.advance, ORDER_A.total);
      expect(advance).toMatchObject({ orderStatus: "job_scheduled", dueCents: ORDER_A.pix, paid: null });

      await readyToFinish(tx, installer1, jobA);
      const doneA = await finish(jobA);
      expect(doneA.billing).toMatchObject({ amountCents: ORDER_A.pix, totalCents: ORDER_A.total });
      const chargeA = (await chargeOf(a))!;
      expect(chargeA.cents).toBe(ORDER_A.pix);
      // A second tap shows the same QR: still one charge.
      await finish(jobA);
      expect((await chargeOf(a))!.txid).toBe(chargeA.txid);
      await asIfCommitted(tx);

      const paidA = bank.simulatePayment({ txid: chargeA.txid, payerName: "Cliente Exemplo" });
      const first = await webhook(paidA.webhookBody);
      expect(first.booked[0]!.outcome).toMatchObject({
        kind: "booked",
        orderStatus: "paid",
        confirmedCents: ORDER_A.total,
        paid: { commission: { accrued: true, amountCents: ORDER_A.commission }, margin: "created" },
      });
      for (let again = 0; again < 2; again += 1) {
        const repeat = await webhook(paidA.webhookBody);
        expect(repeat.status).toBe(200);
        expect(repeat.booked[0]!.outcome.kind).toBe("duplicate");
      }
      // A repeated Finish of a paid order bills nothing.
      expect((await finish(jobA)).job.status).toBe("paid");
      expect(await chargeOf(a)).toBeNull();
      await asIfCommitted(tx);

      // ==== Order B: a partial Pix whose webhook is lost, the rest by a Pix that names no charge ====
      const b = await quoted("Uma persiana", [{ serviceId: blind, qty: 1 }], { step: "base" }, ORDER_B.total);
      const jobB = await agree(b, [[installer1, 10_000]]);
      await readyToFinish(tx, installer1, jobB);
      await finish(jobB);
      const chargeB = (await chargeOf(b))!;
      expect(chargeB.cents).toBe(ORDER_B.total);
      const lost = bank.simulatePayment({ txid: chargeB.txid, amountCents: ORDER_B.firstPix });
      const window = () => reconcileWindow(new Date(Date.now() + 1_000), null);
      const found = await reconcileReceivedPix(tx, bank, window());
      expect(found).toMatchObject({ repeats: 1, skipped: [], failed: [] });
      expect(found.booked.map((x) => x.outcome)).toEqual([
        expect.objectContaining({ kind: "booked", orderStatus: "partially_paid", paid: null }),
      ]);
      expect((await webhook(lost.webhookBody)).booked[0]!.outcome.kind).toBe("duplicate"); // it came after all
      await asIfCommitted(tx);
      expect(
        await rows(tx, sql`select id from payout_accruals where order_id = ${b.orderId}`),
        "nothing accrued on a partly paid order",
      ).toEqual([]);
      await finish(jobB); // the new QR asks for the rest only
      expect((await chargeOf(b))!.cents).toBe(ORDER_B.rest);
      await webhook(
        bank.simulatePayment({ amountCents: ORDER_B.rest, payerName: "Marido Exemplo" }).webhookBody,
      );
      expect(await statusOf(b)).toBe("partially_paid");
      expect(await match(b, ORDER_B.rest)).toMatchObject({ orderStatus: "paid", dueCents: 0, late: null });
      expect(await chargeOf(b), "the QR of the rest was withdrawn").toBeNull();
      await asIfCommitted(tx);

      // ==== Order C: marked paid by hand with money missing, the rest in two parts ====
      const c = await quoted("Uma TV", [{ serviceId: tv, qty: 1 }], { step: "plus20" }, ORDER_C.total);
      await broughtByPartner(c);
      const jobC = await agree(c, [[installer1, 10_000]]);
      await readyToFinish(tx, installer1, jobC);
      await finish(jobC);
      expect(await receive(c, "transfer", ORDER_C.transfer, ORDER_C.total)).toMatchObject({
        orderStatus: "partially_paid",
        dueCents: ORDER_C.total - ORDER_C.transfer,
      });
      const marked = await move(c, "job_scheduled", "paid", { overrideReason: "Paga o resto depois" });
      expect(marked).toMatchObject({
        overridden: true,
        paid: { commission: { accrued: true, amountCents: ORDER_C.commissionAtMark } },
      });
      await asIfCommitted(tx);
      const dueAfterMark = ORDER_C.total - ORDER_C.transfer;
      expect((await receive(c, "cash", ORDER_C.cash, dueAfterMark)).late).toMatchObject({
        overrideCleared: false,
        topUp: { toppedUp: true, amountCents: ORDER_C.topUp1 },
      });
      await webhook(bank.simulatePayment({ amountCents: ORDER_C.pix }).webhookBody);
      expect((await match(c, ORDER_C.pix)).late).toMatchObject({
        overrideCleared: true,
        topUp: { toppedUp: true, amountCents: ORDER_C.topUp2 },
      });
      await asIfCommitted(tx);

      // ==== Order D: an advance, then the client cancels: refused until the advance is refunded ====
      const d = await quoted(
        "Outra persiana",
        [{ serviceId: blind, qty: 1 }],
        { step: "base" },
        ORDER_D.total,
      );
      await agree(d, [[installer2, 10_000]]);
      await receive(d, "card", ORDER_D.advance, ORDER_D.total);
      expect(await codeOf(move(d, "job_scheduled", "lost", { refusalReason: "postponed" }))).toBe(
        "HAS_PAYMENTS",
      );

      // ==== Order E: refused quote, no money ====
      const e = await quoted("Mais uma", [{ serviceId: blind, qty: 1 }], { step: "base" }, ORDER_B.total);
      await move(e, "quote_sent", "lost", { refusalReason: "too_expensive" });

      // ==== A Pix for a charge the panel never made stays in the inbox ====
      const strange = "f".repeat(35);
      await bank.createCharge({ txid: strange, amountCents: UNKNOWN_PIX, expiresInSeconds: 3_600 });
      const unknown = await webhook(bank.simulatePayment({ txid: strange }).webhookBody);
      expect(unknown.booked[0]!.outcome).toMatchObject({ kind: "unmatched", reason: "unknown_txid" });

      // ==== The partner: a correction, a payout, its undo, and the payout again ====
      const commissions = await rows<{ id: string; order_id: string; kind: string; amount_cents: string }>(
        tx,
        sql`select id, order_id, kind, amount_cents from partner_commissions where status = 'accrued'`,
      );
      const beforeCorrection = ORDER_C.commission - ORDER_C.correction;
      await asOwner((inner, audit) =>
        correctPartnerCommission(inner, audit, owner, {
          commissionId: commissions.find((x) => x.order_id === c.orderId && x.kind === "accrual")!.id,
          amountCents: ORDER_C.correction,
          reason: "Combinado com o parceiro",
          expectedOrderTotalCents: beforeCorrection,
        }),
      );
      const due = await rows<{ id: string; amount_cents: string }>(
        tx,
        sql`select id, amount_cents from partner_commissions where status = 'accrued'`,
      );
      expect(due.map((x) => Number(x.amount_cents)).sort((x, y) => x - y)).toEqual([
        ORDER_C.correction,
        ORDER_C.topUp1,
        ORDER_C.commissionAtMark,
        ORDER_C.topUp2,
        ORDER_A.commission,
      ]);
      const payPartner = (actor = owner) =>
        asOwner((inner, audit) =>
          payPartnerCommissions(inner, audit, actor, {
            partnerId: partner,
            commissionIds: due.map((x) => x.id),
            expectedTotalCents: BOOKS.partnerPayout,
            method: "pix",
            paidOn: today,
          }),
        );
      expect(await codeOf(payPartner(who.manager))).toBe("FORBIDDEN");
      const payout = await payPartner();
      expect(await codeOf(payPartner()), "the second tap").toBe("NOT_ACCRUED");
      await asOwner((inner, audit) =>
        undoPartnerPayout(inner, audit, owner, {
          ledgerEntryId: payout.ledgerEntryId,
          reason: "O Pix voltou",
        }),
      );
      expect((await payPartner()).totalCents).toBe(BOOKS.partnerPayout);

      // ==== The owner's own rows ====
      const typed = (type: string, category: string, cents: number, note: string) =>
        asOwner((inner, audit) =>
          createLedgerEntry(inner, audit, owner, {
            draft: {
              type,
              category,
              amount: reais(cents),
              date: today,
              method: "card",
              orderNumber: "",
              note,
            },
          }),
        );
      await typed("expense", "consumables", EXPENSE, "Buchas e parafusos");
      await typed("investment", "tools", INVESTMENT, "Furadeira");

      // ==== The bank reports a refund in processing on A's Pix: journalled once, the money is not touched ====
      // (A refund the bank reports done is booked as money that went back since S1d, rule 5:
      // tests/integration/payments/bank-refunds.test.ts. These figures were worked out by hand without one.)
      const refunded: ReceivedPix = {
        ...store.getPix(paidA.pix.e2eId)!,
        refunds: [{ id: "devolucao1", amountCents: 10_000, status: "EM_PROCESSAMENTO" }],
      };
      store.putPix(refunded);
      expect((await webhook(paidA.webhookBody)).booked[0]!.outcome).toMatchObject({
        kind: "duplicate",
        refundsReported: 1,
      });
      expect((await webhook(paidA.webhookBody)).booked[0]!.outcome).toMatchObject({ refundsReported: 0 });
      await asIfCommitted(tx);

      // ################ The figures ################

      // -- Orders and their money (invariant 2)
      expect([
        await statusOf(a),
        await statusOf(b),
        await statusOf(c),
        await statusOf(d),
        await statusOf(e),
      ]).toEqual(["paid", "paid", "paid", "job_scheduled", "lost"]);
      const received = await rows<{ order_id: string | null; cents: string }>(
        tx,
        sql`select order_id, sum(amount_cents) as cents from payments where status = 'confirmed' group by order_id`,
      );
      expect(new Map(received.map((r) => [r.order_id, Number(r.cents)]))).toEqual(
        new Map<string | null, number>([
          [a.orderId, ORDER_A.total],
          [b.orderId, ORDER_B.total],
          [c.orderId, ORDER_C.total],
          [d.orderId, ORDER_D.advance],
          [null, UNKNOWN_PIX],
        ]),
      );
      expect(
        await rows(tx, sql`select id from orders where paid_override_by is not null`),
        "the mark on C was cleared once its money was complete",
      ).toEqual([]);

      // -- Each payment is income exactly once: same amount, order, method and São Paulo day
      expect(
        await rows(
          tx,
          sql`select p.id from payments p
              left join ledger_entries l on l.payment_id = p.id and l.deleted_at is null and l.type = 'income'
                and l.amount_cents = p.amount_cents and l.method = p.method and l.order_id is not distinct from p.order_id
                and l.date = (p.paid_at at time zone 'America/Sao_Paulo')::date
              group by p.id having count(l.id) <> 1`,
        ),
      ).toEqual([]);
      expect(
        await rows(tx, sql`select id from ledger_entries where type = 'income' and payment_id is null`),
        "no income without a payment",
      ).toEqual([]);

      // -- The bank and the books: every Pix the bank received, once; a last reconcile finds nothing new
      const last = await reconcileReceivedPix(tx, bank, window());
      expect(last).toMatchObject({ booked: [], skipped: [], failed: [], repeats: 5 });
      expect(store.listPix().reduce((sum, p) => sum + p.amountCents, 0)).toBe(BOOKS.pix);

      // -- Installer pay: one accrual per order and person, each payout the sum of its accruals
      const accruals = await rows<{ order_id: string; user_id: string; amount_cents: string }>(
        tx,
        sql`select order_id, user_id, amount_cents from payout_accruals`,
      );
      expect(new Map(accruals.map((x) => [`${x.order_id}:${x.user_id}`, Number(x.amount_cents)]))).toEqual(
        new Map<string, number>([
          [`${a.orderId}:${installer1}`, ORDER_A.installer1],
          [`${a.orderId}:${installer2}`, ORDER_A.installer2],
          [`${b.orderId}:${installer1}`, ORDER_B.installer1],
          [`${c.orderId}:${installer1}`, ORDER_C.installer1],
        ]),
      );
      const payouts = await rows<{ user_id: string; amount_cents: string; status: string }>(
        tx,
        sql`select user_id, amount_cents, status from payouts`,
      );
      expect(new Map(payouts.map((p) => [p.user_id, [Number(p.amount_cents), p.status]]))).toEqual(
        new Map([
          [installer1, [BOOKS.installer1Due, "due"]],
          [installer2, [BOOKS.installer2Due, "due"]],
        ]),
      );

      // -- Margins, and the installer pay inside them is exactly the pay accrued
      const margins = await rows<{
        order_id: string;
        revenue_cents: string;
        margin_cents: string;
        margin_bp: number;
        pay: string;
      }>(
        tx,
        sql`select order_id, revenue_cents, margin_cents, margin_bp, breakdown ->> 'installerCents' as pay from order_margins`,
      );
      expect(
        new Map(
          margins.map((m) => [
            m.order_id,
            { revenue: Number(m.revenue_cents), margin: Number(m.margin_cents), bp: m.margin_bp },
          ]),
        ),
      ).toEqual(
        new Map([
          [a.orderId, { ...ORDER_A.margin }],
          [b.orderId, { ...ORDER_B.margin }],
          [c.orderId, { ...ORDER_C.margin }],
        ]),
      );
      expect(margins.reduce((sum, m) => sum + Number(m.pay), 0)).toBe(
        BOOKS.installer1Due + BOOKS.installer2Due,
      );

      // -- Finance as the owner's page loads it: the summary, P&L and the cash
      await setRowScope(tx, rowScopeOf({ role: "owner", personId: owner }));
      const page = await loadFinanceData(tx, new Date(), { payments: true });
      const month = { from: `${today.slice(0, 7)}-01`, to: today };
      expect(pnlTotals(page.ledger, month)).toMatchObject({
        incomeCents: BOOKS.income,
        expenseCents: BOOKS.expense,
        investmentCents: INVESTMENT,
        profitCents: BOOKS.profit,
      });
      expect(page.calendar.openingCash).toMatchObject({ cents: OPENING_CASH, on: today });
      expect(cashBalance(page.calendar.openingCash.cents, page.ledger, today)).toBe(BOOKS.cashBalance);
      const byMethod = (method: string) =>
        page.ledger
          .filter((x) => x.type === "income" && x.method === method)
          .reduce((sum, x) => sum + x.amountCents, 0);
      expect({
        pix: byMethod("pix"),
        cash: byMethod("cash"),
        transfer: byMethod("transfer"),
        card: byMethod("card"),
      }).toEqual({ pix: BOOKS.pix, cash: BOOKS.cash, transfer: BOOKS.transfer, card: BOOKS.card });
      expect(page.unmatchedPix.filter((x) => !x.resolvedAt)).toHaveLength(1);
      // What is still owed on D is on the page, and nothing else is payable.
      expect(Object.values(page.payments)).toEqual([
        expect.objectContaining({
          orderId: d.orderId,
          stage: "advance",
          confirmedCents: ORDER_D.advance,
          dueCents: ORDER_D.total - ORDER_D.advance,
        }),
      ]);
      // Income = paid orders + the advance on D + the Pix nobody has matched.
      expect(BOOKS.paidOrders + ORDER_D.advance + UNKNOWN_PIX).toBe(BOOKS.income);

      // -- The ledger CSV's amounts add up to the cash change; the accountant's package splits the same rows
      const csv = ledgerFile(page, { city: "all", type: "all", onlyMissing: false }, "ru");
      const csvCents = csv.content
        .trim()
        .split("\r\n")
        .slice(1)
        .flatMap((line) => line.split(";").filter((cell) => /^-?\d+,\d{2}$/.test(cell)))
        .map((cell) => Number(cell.replace(",", "")));
      expect(csvCents).toHaveLength(csv.rowCount);
      expect(csvCents.reduce((sum, x) => sum + x, 0)).toBe(BOOKS.cashChange);
      expect(
        packageContent(today.slice(0, 7), page.ledger, page.nfseByOrder, page.unmatchedPix, today, 3).totals,
      ).toEqual({
        incomeCents: BOOKS.income,
        expenseCents: EXPENSE,
        investmentCents: INVESTMENT,
        payoutsCents: BOOKS.partnerPayout,
      });

      // -- The agents' views and metrics say the same
      const [pnl] = await rows<{ income: string; expense: string; profit: string; margin: string }>(
        tx,
        sql`select sum(income_cents) as income, sum(expense_cents) as expense, sum(profit_cents) as profit,
                   sum(gross_margin_cents) as margin from reporting.v_pnl`,
      );
      expect([pnl!.income, pnl!.expense, pnl!.profit, pnl!.margin].map(Number)).toEqual([
        BOOKS.income,
        BOOKS.expense,
        BOOKS.profit,
        BOOKS.grossMargin,
      ]);
      const metric = async (name: string) =>
        (await queryMetrics(inside(tx), owner, { metric: name, period: { from: today, to: today } })).value;
      expect({
        orders_paid: await metric("orders_paid"),
        revenue: await metric("revenue"),
        avg_ticket: await metric("avg_ticket"),
        net_profit: await metric("net_profit"),
        gross_margin: await metric("gross_margin"),
      }).toEqual({
        orders_paid: 3,
        revenue: BOOKS.paidOrders,
        avg_ticket: BOOKS.averageTicket,
        net_profit: BOOKS.profit,
        gross_margin: BOOKS.grossMargin,
      });

      // -- Every money row has its journal entry (invariant 7)
      expect(
        await rows(
          tx,
          sql`with money as (
                select 'payment' as kind, id from payments
                union all select 'pix_charge', id from pix_charges
                union all select 'unmatched_payment', id from unmatched_payments where resolved_at is not null
                union all select 'ledger_entry', id from ledger_entries
                union all select 'payout', id from payouts
                union all select 'payout_accrual', id from payout_accruals
                union all select 'partner_commission', id from partner_commissions
                union all select 'order_margin', order_id from order_margins)
              select kind, id from money m
              where not exists (select 1 from audit_events a where a.entity_type = m.kind and a.entity_id = m.id::text)`,
        ),
      ).toEqual([]);
      expect(
        await rows(
          tx,
          sql`select 1 from audit_events where action = 'refund_reported' and entity_id in (select id::text from payments)`,
        ),
      ).toHaveLength(1);

      // -- Who sees the money (invariant 6): a manager no books, an installer only their own pay
      const visible = async (role: "manager" | "installer", personId: string) => {
        await setRowScope(tx, rowScopeOf({ role, personId }));
        const { rows: seen } = await tx.execute<Record<string, string>>(
          sql`select (select count(*) from ledger_entries) as ledger, (select count(*) from partner_commissions) as commissions,
                     (select count(*) from order_margins) as margins, (select count(*) from unmatched_payments) as inbox,
                     (select coalesce(sum(amount_cents), 0) from payouts) as pay`,
        );
        return Object.fromEntries(Object.entries(seen[0]!).map(([key, value]) => [key, Number(value)]));
      };
      const nothing = { ledger: 0, commissions: 0, margins: 0, inbox: 0, pay: 0 };
      expect(await visible("manager", who.manager)).toEqual(nothing);
      expect(await visible("installer", installer1)).toEqual({ ...nothing, pay: BOOKS.installer1Due });
      expect(await visible("installer", installer2)).toEqual({ ...nothing, pay: BOOKS.installer2Due });
    });
  }, 60_000);
});
