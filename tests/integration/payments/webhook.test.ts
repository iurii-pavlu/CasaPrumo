import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter, PixError } from "@/server/payments";
import type { PixProvider, PixWebhookDelivery } from "@/server/payments/types";
import { checkWebhookDelivery } from "@/server/payments/webhook";
import { receivePixWebhook } from "@/server/payments/webhook-intake";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run, type World } from "../installer/world";

// B-24b on a real PostgreSQL: the webhook books only what the bank confirms,
// refuses a wrong secret (logged only) or a bad body or certificate (one journal entry), answers a repeat
// delivery with 200 and books nothing, and asks the bank to retry (503) when
// it could not confirm.

const SECRET = "test-webhook-secret-0123456789abcdef";

function bank() {
  const store = createMemoryPixStore();
  return new InterMockAdapter({ webhookSecret: SECRET, store });
}

const delivery = (body: string, providedSecret: string | null = SECRET) => ({
  body,
  providedSecret,
  clientCertVerified: false,
});

async function finishB(tx: DbExecutor, w: World, pix: InterMockAdapter) {
  await readyToFinish(tx, w.installerB, w.jobB);
  await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
  return asOwner(tx, async () => {
    const { rows } = await tx.execute<{ txid: string }>(
      sql`select txid from pix_charges where order_id = ${w.orderB} and status = 'active'`,
    );
    return rows[0].txid;
  });
}

const paymentsOf = (tx: DbExecutor) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ e2e_id: string; amount_cents: string; order_id: string | null }>(
      sql`select e2e_id, amount_cents, order_id from payments where method = 'pix' and raw_ref like '%:webhook'`,
    );
    return rows;
  });

const webhookJournal = (tx: DbExecutor) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ result: string; error_code: string | null; summary_ru: string }>(
      sql`select result, error_code, summary_ru from audit_events where action = 'webhook_received' order by seq`,
    );
    return rows;
  });

describe("Pix webhook (B-24b)", () => {
  it("books the bank's confirmed Pix, and a repeat delivery books nothing", async () => {
    await inWorld(async (tx, w) => {
      const pix = bank();
      const txid = await finishB(tx, w, pix);
      const { webhookBody, pix: sent } = pix.simulatePayment({ txid, payerName: "Joana Silva" });

      const first = await receivePixWebhook(tx, pix, delivery(webhookBody));
      expect(first).toMatchObject({ status: 200, code: "OK", received: 1, unconfirmed: [], retry: [] });
      expect(first.booked[0].outcome).toMatchObject({ kind: "booked", orderStatus: "paid" });
      expect(await orderStatusOf(tx, w.orderB)).toBe("paid");

      const again = await receivePixWebhook(tx, pix, delivery(webhookBody));
      expect(again.status).toBe(200);
      expect(again.booked[0].outcome.kind).toBe("duplicate");
      expect(await paymentsOf(tx)).toEqual([
        { e2e_id: sent.e2eId, amount_cents: "45000", order_id: w.orderB },
      ]);

      const journal = await webhookJournal(tx);
      expect(journal.map((j) => j.result)).toEqual(["ok", "ok"]);
      expect(journal[0].summary_ru).toContain("по заказам 1");
      expect(journal[1].summary_ru).toContain("повторы 1");
      // No payer data in the summary.
      expect(journal.map((j) => j.summary_ru).join(" ")).not.toContain("Joana");
    });
  });

  it("books the bank's amount, not the delivered one", async () => {
    await inWorld(async (tx, w) => {
      const pix = bank();
      const txid = await finishB(tx, w, pix);
      const { webhookBody } = pix.simulatePayment({ txid, amountCents: 20_000 });
      const altered = webhookBody.replace('"valor":"200.00"', '"valor":"450.00"');
      expect(altered).not.toBe(webhookBody);
      const result = await receivePixWebhook(tx, pix, delivery(altered));
      expect(result.booked[0].outcome).toMatchObject({ kind: "booked", orderStatus: "partially_paid" });
      expect((await paymentsOf(tx))[0].amount_cents).toBe("20000");
    });
  });

  it("skips a Pix the bank does not know, so a forged delivery books nothing", async () => {
    await inWorld(async (tx, w) => {
      const pix = bank();
      const txid = await finishB(tx, w, pix);
      // Another "bank" makes a well-formed delivery for our charge; ours never received it.
      const forger = new InterMockAdapter({ webhookSecret: SECRET, store: createMemoryPixStore() });
      await forger.createCharge({ txid, amountCents: 45_000, expiresInSeconds: 3600 });
      const { webhookBody, pix: forged } = forger.simulatePayment({ txid });

      const result = await receivePixWebhook(tx, pix, delivery(webhookBody));
      expect(result).toMatchObject({ status: 200, booked: [], unconfirmed: [forged.e2eId] });
      expect(await paymentsOf(tx)).toEqual([]);
      expect(await orderStatusOf(tx, w.orderB)).toBe("awaiting_payment");
      const [entry] = await webhookJournal(tx);
      expect(entry).toMatchObject({ result: "error", error_code: "UNCONFIRMED" });
    });
  });

  it("refuses a wrong secret unjournalled, and a malformed body or missing certificate journalled, booking nothing", async () => {
    await inWorld(async (tx, w) => {
      const pix = bank();
      const txid = await finishB(tx, w, pix);
      const { webhookBody } = pix.simulatePayment({ txid });

      expect(
        await receivePixWebhook(tx, pix, delivery(webhookBody, "wrong-secret-0123456789abcdefghijkl")),
      ).toMatchObject({
        status: 401,
        code: "WEBHOOK_UNAUTHORIZED",
      });
      expect(await receivePixWebhook(tx, pix, delivery(webhookBody, null))).toMatchObject({ status: 401 });
      expect(await receivePixWebhook(tx, pix, delivery("{not json"))).toMatchObject({
        status: 400,
        code: "WEBHOOK_INVALID",
      });
      // The real bank's adapter also needs the certificate the proxy verified.
      const real: PixProvider = Object.assign(Object.create(pix) as PixProvider, {
        parseWebhook: (d: PixWebhookDelivery) => checkWebhookDelivery(SECRET, d, true),
      });
      expect(await receivePixWebhook(tx, real, delivery(webhookBody))).toMatchObject({
        status: 401,
        code: "WEBHOOK_UNAUTHORIZED",
      });
      expect(await paymentsOf(tx)).toEqual([]);
      // A stranger's guess at the secret writes nothing to the journal; the others are journalled.
      expect((await webhookJournal(tx)).map((j) => j.error_code)).toEqual([
        "WEBHOOK_INVALID",
        "WEBHOOK_UNAUTHORIZED",
      ]);
    });
  });

  it("books the readable entries of a delivery and journals the one it cannot read (B-47 S3)", async () => {
    await inWorld(async (tx, w) => {
      const pix = bank();
      const txid = await finishB(tx, w, pix);
      const { webhookBody, pix: sent } = pix.simulatePayment({ txid });
      const [good] = (JSON.parse(webhookBody) as { pix: Record<string, unknown>[] }).pix;
      // The bank's own entry with no key, and one record the panel cannot read at all.
      const noKey: Record<string, unknown> = { ...good };
      delete noKey.chave;
      const body = JSON.stringify({ pix: [{ endToEndId: "E1", valor: "x" }, noKey] });

      const result = await receivePixWebhook(tx, pix, delivery(body));
      expect(result).toMatchObject({
        status: 200,
        received: 1,
        unreadable: [expect.stringMatching(/^raw:/)],
      });
      expect(result.booked[0].outcome).toMatchObject({ kind: "booked", orderStatus: "paid" });
      expect(await paymentsOf(tx)).toEqual([
        { e2e_id: sent.e2eId, amount_cents: "45000", order_id: w.orderB },
      ]);
      const [entry] = await webhookJournal(tx);
      expect(entry).toMatchObject({ result: "error", error_code: "UNREADABLE" });
      expect(entry!.summary_ru).toContain("запись банка не прочитать 1");

      // Nothing readable at all: refused (400) and journalled, nothing booked.
      const none = await receivePixWebhook(
        tx,
        pix,
        delivery(JSON.stringify({ pix: [{ endToEndId: "E1" }] })),
      );
      expect(none).toMatchObject({ status: 400, code: "WEBHOOK_INVALID" });
      expect(await paymentsOf(tx)).toHaveLength(1);
    });
  });

  it("asks the bank to retry when it could not confirm, and books on the retry", async () => {
    await inWorld(async (tx, w) => {
      const pix = bank();
      const txid = await finishB(tx, w, pix);
      const { webhookBody } = pix.simulatePayment({ txid });
      const down: PixProvider = Object.assign(Object.create(pix) as PixProvider, {
        getReceivedPix: async () => {
          throw new PixError("PROVIDER_UNAVAILABLE", "bank down");
        },
      });

      const first = await receivePixWebhook(tx, down, delivery(webhookBody));
      expect(first).toMatchObject({ status: 503, code: "RETRY", booked: [] });
      expect(first.retry).toHaveLength(1);
      expect(await orderStatusOf(tx, w.orderB)).toBe("awaiting_payment");

      const retry = await receivePixWebhook(tx, pix, delivery(webhookBody));
      expect(retry.status).toBe(200);
      expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
    });
  });
});
