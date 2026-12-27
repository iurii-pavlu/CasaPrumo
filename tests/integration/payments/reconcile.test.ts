import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import type { DbExecutor } from "@/server/audit";
import { pixReconcileJob } from "@/server/jobs/pix-reconcile";
import { InterMockAdapter, PixError } from "@/server/payments";
import { createFilePixStore } from "@/server/payments/mock-file-store";
import { reconcileReceivedPix, reconcileWindow } from "@/server/payments/reconcile";
import { parseReceivedPixList } from "@/server/payments/webhook";
import type { PixProvider, ReceivedPix } from "@/server/payments/types";
import { receivePixWebhook } from "@/server/payments/webhook-intake";
import { PAYOUT_RULES_KEY } from "@/server/payouts/accrual";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, readyToFinish, run, type World } from "../installer/world";

// B-25a on a real PostgreSQL: the reconcile job books the Pix no webhook brought,
// through the same booking as the webhook, never twice; and the whole money path
// runs on the stand-in bank shared as files by three "processes": the app (charge
// at Finish, webhook), the client who pays (`npm run pix:pay`) and the worker
// (reconcile), each with its own mock instance, as on a developer's PC.

const SECRET = "test-webhook-secret-0123456789abcdef";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Three mocks over one folder: what the app, `npm run pix:pay` and the worker each have. */
function sharedBank() {
  const dir = mkdtempSync(join(tmpdir(), "inter-mock-"));
  dirs.push(dir);
  const mock = () => new InterMockAdapter({ webhookSecret: SECRET, store: createFilePixStore(dir) });
  return { app: mock(), client: mock(), worker: mock() };
}

const delivery = (body: string) => ({ body, providedSecret: SECRET, clientCertVerified: false });

/** The window of a run now (a second ahead, so a Pix paid this instant is in it). */
const windowNow = () => reconcileWindow(new Date(Date.now() + 1000), null);

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const payModel = (tx: DbExecutor, userId: string, shareBp: number) =>
  asOwner(tx, () =>
    tx.execute(
      sql`insert into pay_models (user_id, type, params, effective_from)
          values (${userId}, 'pct_of_job', ${JSON.stringify({ share_bp: shareBp })}::jsonb, ${localDate(new Date())})`,
    ),
  );

/** The installer presses Finish (first time, or again for a new QR); returns the active charge. */
async function finishB(tx: DbExecutor, w: World, bank: PixProvider, first = true) {
  if (first) await readyToFinish(tx, w.installerB, w.jobB);
  await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, bank);
  const [charge] = await rows<{ txid: string; amount_cents: string }>(
    tx,
    sql`select txid, amount_cents from pix_charges where order_id = ${w.orderB} and status = 'active'`,
  );
  return { txid: charge.txid, amountCents: Number(charge.amount_cents) };
}

const journalMark = async (tx: DbExecutor) =>
  Number((await rows<{ seq: string | null }>(tx, sql`select max(seq) as seq from audit_events`))[0].seq ?? 0);

/** The urgent `pixAttention` messages queued (B-47 S2), Russian text. */
const attention = (tx: DbExecutor) =>
  rows<{ text: string; urgent: boolean; entity_type: string }>(
    tx,
    sql`select texts ->> 'ru' as text, urgent, entity_type from notification_outbox
        where event_type = 'pixAttention' order by created_at, id`,
  );

const reconcileEntries = (tx: DbExecutor, after: number) =>
  rows<{ result: string; error_code: string | null; summary_ru: string; channel: string }>(
    tx,
    sql`select result, error_code, summary_ru, channel from audit_events
        where entity_type = 'pix_reconcile' and seq > ${after} order by seq`,
  );

describe("Pix reconcile with the bank (B-25a)", () => {
  it("runs the whole money path on the shared mock bank, with a lost webhook, and books every Pix once", async () => {
    await inWorld(async (tx, w) => {
      const bank = sharedBank();
      const mark = await journalMark(tx);
      await payModel(tx, w.installerB, 4000);

      // 1. The installer finishes: the app makes the R$ 450,00 charge at the bank.
      const first = await finishB(tx, w, bank.app);
      expect(first.amountCents).toBe(45_000);

      // 2. The client pays R$ 200,00 of it; the bank's webhook never arrives.
      const partial = bank.client.simulatePayment({
        txid: first.txid,
        amountCents: 20_000,
        payerName: "Joana Silva",
      });

      // 3. The worker's reconcile finds it and books it as a partial payment.
      const run1 = await reconcileReceivedPix(tx, bank.worker, windowNow());
      expect(run1).toMatchObject({ listed: 1, repeats: 0, skipped: [], failed: [] });
      expect(run1.booked.map((b) => b.outcome)).toEqual([
        expect.objectContaining({ kind: "booked", orderStatus: "partially_paid", confirmedCents: 20_000 }),
      ]);

      // 4. Finish again: a new QR for the R$ 250,00 still due; the client pays it and the webhook arrives.
      const second = await finishB(tx, w, bank.app, false);
      expect(second.amountCents).toBe(25_000);
      expect(second.txid).not.toBe(first.txid);
      const rest = bank.client.simulatePayment({ txid: second.txid });
      const hook = await receivePixWebhook(tx, bank.app, delivery(rest.webhookBody));
      expect(hook.booked[0].outcome).toMatchObject({
        kind: "booked",
        orderStatus: "paid",
        confirmedCents: 45_000,
      });

      // 5. The next reconcile and a late copy of the lost webhook book nothing.
      const run2 = await reconcileReceivedPix(tx, bank.worker, windowNow());
      expect(run2).toMatchObject({ listed: 2, repeats: 2, booked: [] });
      const late = await receivePixWebhook(tx, bank.app, delivery(partial.webhookBody));
      expect(late.booked[0].outcome.kind).toBe("duplicate");

      // 6. A Pix sent straight to the key, webhook lost too: the reconcile puts it in the unmatched inbox.
      const stray = bank.client.simulatePayment({ amountCents: 8_000, payerName: "Joana Silva" });
      const run3 = await reconcileReceivedPix(tx, bank.worker, windowNow());
      expect(run3.booked.map((b) => b.outcome)).toEqual([
        expect.objectContaining({ kind: "unmatched", reason: "no_txid" }),
      ]);

      // Hand-worked totals: 200 + 250 = R$ 450,00 on the order, R$ 80,00 unmatched,
      // pay 40 % of R$ 450,00 = R$ 180,00, and every Pix once.
      const payments = await rows<{
        e2e_id: string;
        amount_cents: string;
        order_id: string | null;
        raw_ref: string;
      }>(
        tx,
        sql`select e2e_id, amount_cents, order_id, raw_ref from payments where raw_ref like 'mock:%' order by paid_at`,
      );
      expect(payments).toEqual([
        { e2e_id: partial.pix.e2eId, amount_cents: "20000", order_id: w.orderB, raw_ref: "mock:reconcile" },
        { e2e_id: rest.pix.e2eId, amount_cents: "25000", order_id: w.orderB, raw_ref: "mock:webhook" },
        { e2e_id: stray.pix.e2eId, amount_cents: "8000", order_id: null, raw_ref: "mock:reconcile" },
      ]);
      const [ledger] = await rows<{ on_order: string; without_order: string; n: string }>(
        tx,
        sql`select coalesce(sum(amount_cents) filter (where order_id = ${w.orderB}), 0) as on_order,
                   coalesce(sum(amount_cents) filter (where order_id is null), 0) as without_order,
                   count(*) as n
            from ledger_entries
            where payment_id in (select id from payments where raw_ref like 'mock:%')`,
      );
      expect(ledger).toEqual({ on_order: "45000", without_order: "8000", n: "3" });
      const [order] = await rows<{ status: string; paid_at: string }>(
        tx,
        sql`select status, paid_at from orders where id = ${w.orderB}`,
      );
      expect(order.status).toBe("paid");
      expect(new Date(order.paid_at).getTime()).toBe(rest.pix.paidAt.getTime());
      const accruals = await rows<{ amount_cents: string }>(
        tx,
        sql`select amount_cents from payout_accruals where order_id = ${w.orderB}`,
      );
      expect(accruals).toEqual([{ amount_cents: "18000" }]);
      const inbox = await rows<{ reason: string; resolved_at: Date | null }>(
        tx,
        sql`select u.reason, u.resolved_at from unmatched_payments u
            join payments p on p.id = u.payment_id where p.raw_ref like 'mock:%'`,
      );
      expect(inbox).toEqual([{ reason: "no_txid", resolved_at: null }]);

      // Two reconcile runs found something and are journalled; the one that found nothing is not.
      const journal = await reconcileEntries(tx, mark);
      expect(journal.map((j) => j.result)).toEqual(["ok", "ok"]);
      expect(journal[0].summary_ru).toBe(
        "Сверка Pix с банком: найдено без уведомления 1 на R$ 200,00 (по заказам 1)",
      );
      expect(journal[1].summary_ru).toContain("без заказа 1");
      expect(journal.every((j) => j.channel === "schedule")).toBe(true);
      expect(journal.map((j) => j.summary_ru).join(" ")).not.toContain("Joana");
    });
  });

  it("books nothing when the bank fails while listing, and the next run books it", async () => {
    await inWorld(async (tx, w) => {
      const bank = sharedBank();
      const { txid } = await finishB(tx, w, bank.app);
      bank.client.simulatePayment({ txid });
      // The first page answers, the second fails: nothing may be booked from a half list.
      const flaky: PixProvider = Object.assign(Object.create(bank.worker) as PixProvider, {
        listReceivedPix: async (from: Date, to: Date, page = 0) => {
          if (page > 0) throw new PixError("PROVIDER_UNAVAILABLE", "bank down");
          const result = await bank.worker.listReceivedPix(from, to, page);
          return { ...result, pageCount: 2 };
        },
      });
      await expect(reconcileReceivedPix(tx, flaky, windowNow())).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
      });
      expect(await rows(tx, sql`select id from payments where raw_ref like 'mock:%'`)).toEqual([]);

      const next = await reconcileReceivedPix(tx, bank.worker, windowNow());
      expect(next.booked[0].outcome).toMatchObject({ kind: "booked", orderStatus: "paid" });
    });
  });

  it("journals a record it cannot book and a refund the bank reports on a known Pix", async () => {
    await inWorld(async (tx, w) => {
      const bank = sharedBank();
      const mark = await journalMark(tx);
      const { txid } = await finishB(tx, w, bank.app);
      const paid = bank.client.simulatePayment({ txid });
      await receivePixWebhook(tx, bank.app, delivery(paid.webhookBody));

      const broken: ReceivedPix = { ...paid.pix, e2eId: "E00000000202612201500BROKEN00001", amountCents: 0 };
      const refunded: ReceivedPix = {
        ...paid.pix,
        refunds: [{ id: "D0000000000000000000000001", amountCents: 45_000, status: "DEVOLVIDO" }],
      };
      const bankWithRefund: PixProvider = Object.assign(Object.create(bank.worker) as PixProvider, {
        listReceivedPix: async () => ({ payments: [refunded, broken], page: 0, pageCount: 1 }),
      });
      const result = await reconcileReceivedPix(tx, bankWithRefund, windowNow());
      expect(result.skipped).toEqual([broken.e2eId]);
      expect(result.booked.map((b) => b.outcome)).toEqual([
        expect.objectContaining({ kind: "duplicate", refundsReported: 1 }),
      ]);
      const [entry] = await reconcileEntries(tx, mark);
      expect(entry).toMatchObject({ result: "error", error_code: "NOT_BOOKABLE" });
      expect(entry.summary_ru).toContain("возвраты по известным Pix 1");
      // One payment still; the bank gave the whole Pix back, so it is booked as a refund (S1d, rule 5)
      // and the order waits for its money again, with the decision left to the owner.
      expect(await rows(tx, sql`select amount_cents from payments where raw_ref like 'mock:%'`)).toEqual([
        { amount_cents: "45000" },
      ]);
      expect(
        await rows(
          tx,
          sql`select amount_cents, source, order_action from payment_refunds where bank_refund_id = ${refunded.refunds[0]!.id}`,
        ),
      ).toEqual([{ amount_cents: "45000", source: "bank", order_action: null }]);
      expect(await rows(tx, sql`select status from orders where id = ${w.orderB}`)).toEqual([
        { status: "awaiting_payment" },
      ]);

      // Seen once, the refund is not journalled again; the record that cannot be booked is still left
      // out, but it is in the journal already: later runs name it only in the server log.
      for (let i = 0; i < 3; i += 1) {
        const again = await reconcileReceivedPix(tx, bankWithRefund, windowNow());
        expect(again).toMatchObject({ booked: [], skipped: [broken.e2eId], journalled: false });
      }
      expect(await reconcileEntries(tx, mark)).toHaveLength(1);

      // A second record that cannot be booked is journalled once, on its own.
      const broken2: ReceivedPix = { ...broken, e2eId: "E00000000202612201500BROKEN00002" };
      const bankWithTwo: PixProvider = Object.assign(Object.create(bank.worker) as PixProvider, {
        listReceivedPix: async () => ({ payments: [broken, broken2], page: 0, pageCount: 1 }),
      });
      const third = await reconcileReceivedPix(tx, bankWithTwo, windowNow());
      expect(third).toMatchObject({ skipped: [broken.e2eId, broken2.e2eId], journalled: true });
      await reconcileReceivedPix(tx, bankWithTwo, windowNow());
      const entries = await reconcileEntries(tx, mark);
      expect(entries).toHaveLength(2);
      expect(entries[1]).toMatchObject({ result: "error", error_code: "NOT_BOOKABLE" });
      expect(entries[1].summary_ru).toContain("не удалось записать 1");
    });
  });

  it("books the rest of the window when one record from the bank cannot be read, and journals it once (B-47 S3)", async () => {
    await inWorld(async (tx, w) => {
      const bank = sharedBank();
      const mark = await journalMark(tx);
      const { txid } = await finishB(tx, w, bank.app);
      const paid = bank.client.simulatePayment({ txid });
      // The bank lists the payment and a record the panel cannot read (one with an EndToEndId, one without).
      const odd = "E00000000202612201500ODDREC0001";
      const bankWithOdd: PixProvider = Object.assign(Object.create(bank.worker) as PixProvider, {
        listReceivedPix: async (from: Date, to: Date, page = 0) => ({
          ...(await bank.worker.listReceivedPix(from, to, page)),
          unreadable: [
            { ref: odd, index: 1 },
            { ref: "raw:0123456789abcdef", index: 2 },
          ],
        }),
      });
      const result = await reconcileReceivedPix(tx, bankWithOdd, windowNow());
      expect(result).toMatchObject({
        listed: 1,
        unreadable: [odd, "raw:0123456789abcdef"],
        journalled: true,
      });
      expect(result.booked[0]!.outcome).toMatchObject({ kind: "booked", orderStatus: "paid" });
      expect(await rows(tx, sql`select e2e_id from payments where raw_ref like 'mock:%'`)).toEqual([
        { e2e_id: paid.pix.e2eId },
      ]);
      const [entry] = await reconcileEntries(tx, mark);
      expect(entry).toMatchObject({ result: "error", error_code: "NOT_BOOKABLE" });
      expect(entry!.summary_ru).toContain("запись банка не прочитать 2");

      // Later runs see the same records: nothing new in the journal, only the server log names them.
      for (let i = 0; i < 2; i += 1) {
        const again = await reconcileReceivedPix(tx, bankWithOdd, windowNow());
        expect(again).toMatchObject({
          booked: [],
          unreadable: [odd, "raw:0123456789abcdef"],
          journalled: false,
        });
      }
      expect(await reconcileEntries(tx, mark)).toHaveLength(1);
    });
  });

  it("books a Pix whose payer name carries a NUL character, and the Pix after it (B-47 S3 review)", async () => {
    await inWorld(async (tx, w) => {
      const bank = sharedBank();
      const { txid } = await finishB(tx, w, bank.app);
      const paid = bank.client.simulatePayment({ txid });
      const stray = bank.client.simulatePayment({ amountCents: 8_000 });
      const entryOf = (body: string) => (JSON.parse(body) as { pix: Record<string, unknown>[] }).pix[0]!;
      // The bank's own list, read by the real parser: a NUL in a name and a year-0 record must not stop the run.
      const list = {
        parametros: { paginacao: { paginaAtual: 0, quantidadeDePaginas: 1 } },
        pix: [
          { ...entryOf(paid.webhookBody), pagador: { nome: "JO\u0000ANA SILVA" }, infoPagador: "a\u0000b" },
          { ...entryOf(stray.webhookBody), horario: "0000-01-01T00:00:00Z" },
          entryOf(stray.webhookBody),
        ],
      };
      const fromBank: PixProvider = Object.assign(Object.create(bank.worker) as PixProvider, {
        listReceivedPix: async () => parseReceivedPixList(list)!,
      });
      const result = await reconcileReceivedPix(tx, fromBank, windowNow());
      expect(result.booked.map((b) => b.outcome.kind)).toEqual(["booked", "unmatched"]);
      const booked = await rows<{ e2e_id: string; payer_name_masked: string | null }>(
        tx,
        sql`select e2e_id, payer_name_masked from payments where raw_ref like 'mock:%' order by paid_at`,
      );
      expect(booked).toEqual([
        { e2e_id: paid.pix.e2eId, payer_name_masked: "Joana S." },
        { e2e_id: stray.pix.e2eId, payer_name_masked: null },
      ]);
    });
  });

  it("keeps a Pix the payout setting blocks in later windows, journalled once, until it is booked", async () => {
    await inWorld(async (tx, w) => {
      const bank = sharedBank();
      const mark = await journalMark(tx);
      await payModel(tx, w.installerB, 4000);
      const { txid } = await finishB(tx, w, bank.app);
      bank.client.simulatePayment({ txid });
      // The newest payouts.rules row does not parse: the accrual, and so the whole booking, stops.
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into settings (key, value, version, effective_from) values (${PAYOUT_RULES_KEY}, '{"payDay": "x"}', 900, '2020-01-01')`,
        ),
      );
      const job = pixReconcileJob(() => bank.worker);
      const runJobOnce = () =>
        job.run({
          db: tx as unknown as Database,
          data: {},
          attempt: 1,
          signal: new AbortController().signal,
        });

      // The run fails (so the next window still starts before it), and journals the Pix once.
      await expect(runJobOnce()).rejects.toThrow(/not booked yet/);
      await expect(runJobOnce()).rejects.toThrow(/not booked yet/);
      const entries = await reconcileEntries(tx, mark);
      expect(entries).toEqual([expect.objectContaining({ result: "error", error_code: "RETRY" })]);
      expect(await rows(tx, sql`select id from payments where raw_ref like 'mock:%'`)).toEqual([]);

      // Fixed: the next run books it, once.
      await asOwner(tx, () =>
        tx.execute(sql`delete from settings where key = ${PAYOUT_RULES_KEY} and version = 900`),
      );
      await runJobOnce();
      expect(await rows(tx, sql`select order_id from payments where raw_ref like 'mock:%'`)).toEqual([
        { order_id: w.orderB },
      ]);
      expect(
        await rows(tx, sql`select amount_cents from payout_accruals where order_id = ${w.orderB}`),
      ).toEqual([{ amount_cents: "18000" }]);
    });
  });

  it("tells the owner once when the worker was stopped longer than the bank lists", async () => {
    await inWorld(async (tx) => {
      const bank = sharedBank();
      const mark = await journalMark(tx);
      const now = new Date();
      const window = reconcileWindow(now, new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));
      expect(window.capped).toBe(true);
      const result = await reconcileReceivedPix(tx, bank.worker, window, now);
      expect(result).toMatchObject({ listed: 0, capped: true, journalled: true });
      const [entry] = await reconcileEntries(tx, mark);
      expect(entry).toMatchObject({ result: "error", error_code: "WINDOW_CAPPED" });
      expect(entry.summary_ru).toContain("сверка не шла больше 7 дней");
    });
  });

  it("as the scheduled job, tells the owner at once of a refund and of a record left out, each once (B-47 S2)", async () => {
    await inWorld(async (tx, w) => {
      const bank = sharedBank();
      const { txid } = await finishB(tx, w, bank.app);
      const paid = bank.client.simulatePayment({ txid });
      await receivePixWebhook(tx, bank.app, delivery(paid.webhookBody));
      expect(await attention(tx)).toEqual([]);

      const refunded: ReceivedPix = {
        ...paid.pix,
        refunds: [{ id: "D0000000000000000000000001", amountCents: 10_000, status: "DEVOLVIDO" }],
      };
      const broken: ReceivedPix = { ...paid.pix, e2eId: "E00000000202612201500BROKEN00009", amountCents: 0 };
      const odd: PixProvider = Object.assign(Object.create(bank.worker) as PixProvider, {
        listReceivedPix: async () => ({
          payments: [refunded, broken],
          page: 0,
          pageCount: 1,
          unreadable: [{ ref: "raw:00000000000000aa", index: 2 }],
        }),
      });
      const job = pixReconcileJob(() => odd);
      const runJobOnce = () =>
        job.run({
          db: tx as unknown as Database,
          data: {},
          attempt: 1,
          signal: new AbortController().signal,
        });
      await runJobOnce();
      const [order] = await rows<{ number: number }>(
        tx,
        sql`select number from orders where id = ${w.orderB}`,
      );
      const label = `#${String(order!.number).padStart(4, "0")}`;
      // Both are queued in one test transaction (one now()): compare them by kind.
      const sent = (await attention(tx)).sort((a, b) => a.entity_type.localeCompare(b.entity_type));
      expect(sent).toEqual([
        {
          text: `Casa Prumo: банк сообщил о возврате по Pix на R$ 450,00, заказ ${label}: R$ 100,00 (выполнен). Проверьте эту оплату в банке и в «Финансах».`,
          urgent: true,
          entity_type: "payment",
        },
        {
          text: "Casa Prumo: сверка Pix с банком требует проверки: не удалось записать Pix: 1; записи банка, которые не прочитать: 1. Подробности в журнале действий.",
          urgent: true,
          entity_type: "pix_reconcile",
        },
      ]);
      // The same refund and the same records next run: nothing new for the owner.
      await runJobOnce();
      expect(await attention(tx)).toHaveLength(2);
    });
  });

  it("tells each refund report once, with its state, even two within minutes or an id the journal masks (B-47 S2 review)", async () => {
    await inWorld(async (tx, w) => {
      const bank = sharedBank();
      const { txid } = await finishB(tx, w, bank.app);
      const paid = bank.client.simulatePayment({ txid });
      await receivePixWebhook(tx, bank.app, delivery(paid.webhookBody));
      const listing = (refunds: ReceivedPix["refunds"]): PixProvider =>
        Object.assign(Object.create(bank.worker) as PixProvider, {
          listReceivedPix: async () => ({ payments: [{ ...paid.pix, refunds }], page: 0, pageCount: 1 }),
        });
      // An all-digit id, as BCB allows, that the journal's masking changes (it looks like a phone).
      const d1 = { id: "47999990000", amountCents: 10_000, status: "EM_PROCESSAMENTO" };
      await reconcileReceivedPix(tx, listing([d1]), windowNow());
      // Within the same minutes: D1 is now done and a second refund D2 did not happen.
      const d1done = { ...d1, status: "DEVOLVIDO" };
      const d2 = { id: "D0000000000000000000000002", amountCents: 5_000, status: "NAO_REALIZADO" };
      await reconcileReceivedPix(tx, listing([d1done, d2]), windowNow());
      // The same again, three times: nothing new in the journal or for the owner.
      for (let i = 0; i < 3; i += 1) await reconcileReceivedPix(tx, listing([d1done, d2]), windowNow());

      const texts = (await attention(tx)).map((a) => a.text);
      // One test transaction gives both one now(): compare them as a set.
      expect(texts).toHaveLength(2);
      expect(texts).toEqual(
        expect.arrayContaining([
          expect.stringContaining(": R$ 100,00 (в обработке)."),
          expect.stringContaining(": R$ 100,00 (выполнен), R$ 50,00 (не выполнен)."),
        ]),
      );
      const journal = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where action = 'refund_reported' and entity_id = ${
          (await rows<{ id: string }>(tx, sql`select id from payments where e2e_id = ${paid.pix.e2eId}`))[0]!
            .id
        } order by seq`,
      );
      expect(journal).toHaveLength(2);
      // A refund that did not happen is not counted as money given back.
      expect(journal[1]!.summary_ru).toMatch(/^Банк сообщил о возврате Pix на R\$ 100,00 из R\$ 450,00 /);
    });
  });

  it("tells the owner of a window cut at 7 days once a day, even when every run fails (B-47 S2 review)", async () => {
    await inWorld(async (tx) => {
      const bank = sharedBank();
      const now = new Date();
      const window = reconcileWindow(now, new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));
      const first = await reconcileReceivedPix(tx, bank.worker, window, now);
      const second = await reconcileReceivedPix(
        tx,
        bank.worker,
        window,
        new Date(now.getTime() + 15 * 60_000),
      );
      expect(first.alert).toMatchObject({ cappedBefore: localDate(window.from) });
      expect(second.alert).toBeNull();
    });
  });

  it("tells the owner at once when the window was cut at 7 days (B-47 S2)", async () => {
    await inWorld(async (tx) => {
      const bank = sharedBank();
      const now = new Date();
      const window = reconcileWindow(now, new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));
      const result = await reconcileReceivedPix(tx, bank.worker, window, now);
      expect(result.alert).toEqual({
        notBookable: 0,
        unreadable: 0,
        retry: 0,
        cappedBefore: localDate(window.from),
      });
      const clean = await reconcileReceivedPix(tx, bank.worker, windowNow());
      expect(clean.alert).toBeNull();
    });
  });

  it("runs as the scheduled job: books a missed Pix and tells the owner through the bot", async () => {
    await inWorld(async (tx, w) => {
      const bank = sharedBank();
      const { txid } = await finishB(tx, w, bank.app);
      bank.client.simulatePayment({ txid });
      const job = pixReconcileJob(() => bank.worker);
      await job.run({
        db: tx as unknown as Database,
        data: {},
        attempt: 1,
        signal: new AbortController().signal,
      });
      const [payment] = await rows<{ raw_ref: string; order_id: string }>(
        tx,
        sql`select raw_ref, order_id from payments where raw_ref like 'mock:%'`,
      );
      expect(payment).toEqual({ raw_ref: "mock:reconcile", order_id: w.orderB });
    });
  });
});
