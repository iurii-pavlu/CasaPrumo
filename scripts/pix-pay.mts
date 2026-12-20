/**
 * "The client pays" on the stand-in bank (B-25a): the last step of a local
 * end-to-end run of the money path, on Windows or Linux.
 *   npm run pix:pay -- 142                 pays the active Pix charge of order #0142
 *   npm run pix:pay -- 142 --amount 200    pays part of it
 *   npm run pix:pay -- 142 --no-webhook    the webhook is lost: the reconcile job books it
 *   npm run pix:pay -- --no-txid --amount 80 --payer "Joana Silva"   a Pix straight to the key
 * Needs the mock (INTER_* empty), INTER_MOCK_DIR set for the app, the worker and this, and
 * the app running with CP_DATA_SOURCE=db. It only pays the mock and posts the bank's webhook;
 * the app books what the mock bank reports. Reads the charge with the app's own login.
 */
import { existsSync } from "node:fs";
import { and, desc, eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { assertAppRole, createAppDb } from "@/server/db";
import { formatMoney } from "@/lib/format";
import { mockBankForPay, parsePixPayArgs, PIX_PAY_USAGE, sendMockWebhook } from "@/server/payments/mock-pay";
import { orderNumber } from "@/server/repositories/db/shared";

if (!process.env.APP_DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");

let args;
let mock;
try {
  args = parsePixPayArgs(process.argv.slice(2));
  mock = mockBankForPay(process.env);
} catch (error) {
  console.error(`${(error as Error).message}\n\n${PIX_PAY_USAGE}`);
  process.exit(1);
}

let txid: string | undefined;
if (args.orderNumber !== null) {
  const db = createAppDb(undefined, 1);
  try {
    await assertAppRole(db);
    const label = orderNumber(args.orderNumber);
    const charge = await db.transaction(async (tx) => {
      await setRowScope(tx, systemScope);
      const [row] = await tx
        .select({ txid: schema.pixCharges.txid, amountCents: schema.pixCharges.amountCents })
        .from(schema.pixCharges)
        .innerJoin(schema.orders, eq(schema.orders.id, schema.pixCharges.orderId))
        .where(and(eq(schema.orders.number, args.orderNumber!), eq(schema.pixCharges.status, "active")))
        .orderBy(desc(schema.pixCharges.createdAt))
        .limit(1);
      return row;
    });
    if (!charge) {
      console.error(
        `Order ${label} has no active Pix charge. Finish its job on the installer's phone (/m) first; ` +
          "a charge that ran out gets a new QR from the same Finish button.",
      );
      process.exit(1);
    }
    txid = charge.txid;
    console.log(`Order ${label}: active charge of ${formatMoney(Number(charge.amountCents))}.`);
  } finally {
    await db.$client.end();
  }
}

let paid;
try {
  paid = mock.bank.simulatePayment({
    txid,
    amountCents: args.amountCents ?? undefined,
    payerName: args.payerName ?? undefined,
  });
} catch (error) {
  console.error(`The mock bank refused the payment: ${(error as Error).message}`);
  process.exit(1);
}
console.log(
  `Paid ${formatMoney(paid.pix.amountCents)} on the mock bank${txid ? "" : " to the Pix key (no charge)"}; ` +
    `EndToEndId ${paid.pix.e2eId}.`,
);

const reconcileHint =
  "The reconcile job books it: keep `npm run worker` running (every 15 min) or run `npm run worker -- inter_pix_reconcile`.";
if (!args.webhook) console.log(`Webhook left out on purpose. ${reconcileHint}`);
else if (!mock.webhookSecret)
  console.log(`INTER_WEBHOOK_SECRET is empty, so no webhook was sent. ${reconcileHint}`);
else {
  const base = process.env.APP_BASE_URL || "http://localhost:3000";
  const sent = await sendMockWebhook(base, mock.webhookSecret, paid.webhookBody);
  if (sent.status === null)
    console.log(`The app at ${base} did not answer (${sent.error}). ${reconcileHint}`);
  else if (sent.status === 200)
    console.log(`Webhook delivered to ${base}: booked by the app (${sent.code}).`);
  else console.log(`Webhook answered ${sent.status} ${sent.code ?? ""}. ${reconcileHint}`);
}
