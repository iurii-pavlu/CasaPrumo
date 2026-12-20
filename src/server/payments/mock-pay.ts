/**
 * "The client pays" on the stand-in bank (B-25a), for a local end-to-end run
 * of the money path (`npm run pix:pay`, docs/BACKEND.md §4.4, §13):
 *
 * 1. the installer finishes the job (the app makes the Pix charge on the mock);
 * 2. this pays it on the mock (`simulatePayment`), in the files the app and the
 *    worker share (INTER_MOCK_DIR), and
 * 3. sends the bank's webhook to the running app, or leaves it out
 *    (`--no-webhook`) so the reconcile job finds the Pix, as when a webhook is lost.
 *
 * Refused unless the mock is the bank (all INTER_* connection variables empty),
 * INTER_MOCK_DIR is set, APP_BASE_URL is on this PC (localhost) and this is not a
 * production run: it can never pay
 * anything real, and it never writes to the database itself; the app books
 * what the mock bank reports, as it would for Banco Inter.
 */
import { readPixConfig } from "./config";
import { InterMockAdapter } from "./mock-adapter";
import { createFilePixStore, MOCK_DIR_VAR } from "./mock-file-store";

export const PIX_PAY_USAGE = [
  "Usage:",
  '  npm run pix:pay -- <order number> [--amount 120,50] [--payer "Joana Silva"] [--no-webhook]',
  '  npm run pix:pay -- --no-txid --amount 80 [--payer "Joana Silva"] [--no-webhook]',
  "Pays the order's active Pix charge on the bank mock (the whole charge unless --amount),",
  "or with --no-txid a Pix straight to the key (it lands in «Pix без заказа»).",
  "--no-webhook: the bank's notice is lost; the reconcile job (npm run worker) books it.",
].join("\n");

export interface PixPayArgs {
  /** Order number as typed (142, 0142, #0142), or null with --no-txid. */
  orderNumber: number | null;
  amountCents: number | null;
  payerName: string | null;
  webhook: boolean;
}

/** "120", "120,5", "120.50", "1.234,56" → centavos; null when it is not an amount. */
export function parseAmount(text: string): number | null {
  const t = text.trim().replace(/^R\$\s*/i, "");
  const m = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2})|\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const whole = Number(m[1].replaceAll(".", ""));
  const fraction = (m[2] ?? m[3] ?? "").padEnd(2, "0");
  const cents = whole * 100 + Number(fraction || "0");
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

/** Reads the command line; throws an Error with the reason (the script prints it with the usage). */
export function parsePixPayArgs(argv: readonly string[]): PixPayArgs {
  let orderNumber: number | null = null;
  let amountCents: number | null = null;
  let payerName: string | null = null;
  let webhook = true;
  let noTxid = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-webhook") webhook = false;
    else if (arg === "--no-txid") noTxid = true;
    else if (arg === "--amount" || arg === "--payer") {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      i += 1;
      if (arg === "--payer") payerName = value.trim() || null;
      else {
        amountCents = parseAmount(value);
        if (amountCents === null) throw new Error(`Not an amount: ${value}`);
      }
    } else if (/^#?\d{1,9}$/.test(arg) && orderNumber === null) orderNumber = Number(arg.replace("#", ""));
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (noTxid && orderNumber !== null) throw new Error("Give an order number or --no-txid, not both");
  if (!noTxid && orderNumber === null) throw new Error("Give the order number, or --no-txid");
  if (noTxid && amountCents === null) throw new Error("A Pix with --no-txid needs --amount");
  return { orderNumber, amountCents, payerName, webhook };
}

/** Empty (the script's default, http://localhost:3000) or an http(s) address on this PC. */
export function isLocalAppUrl(value: string | undefined): boolean {
  if (!value) return true;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}

/** The stand-in bank in INTER_MOCK_DIR, or an Error saying why this run may not pay. */
export function mockBankForPay(env: Record<string, string | undefined>): {
  bank: InterMockAdapter;
  webhookSecret: string;
} {
  if (env.NODE_ENV === "production")
    throw new Error("Refused on a production run: the mock bank is for local runs only.");
  // The server's own .env has no NODE_ENV (only `next start` sets it), so this is the guard there:
  // until Banco Inter is connected the server runs on the mock too, and a "payment" here would be
  // booked as real income. Only an app on this PC may be paid.
  if (!isLocalAppUrl(env.APP_BASE_URL))
    throw new Error(
      `APP_BASE_URL is ${env.APP_BASE_URL}: this only pays an app on this PC (localhost). Nothing was paid.`,
    );
  const config = readPixConfig(env);
  if (config.mode !== "mock")
    throw new Error(
      "Banco Inter is configured (INTER_* set): this only pays the stand-in bank. Nothing was paid.",
    );
  const dir = (env[MOCK_DIR_VAR] ?? "").trim();
  if (!dir)
    throw new Error(
      `${MOCK_DIR_VAR} is empty: set it in .env (e.g. ${MOCK_DIR_VAR}=inter-mock) and restart the app and the worker, ` +
        "so all three share the stand-in bank.",
    );
  return {
    bank: new InterMockAdapter({ webhookSecret: config.webhookSecret, store: createFilePixStore(dir) }),
    webhookSecret: config.webhookSecret,
  };
}

export interface WebhookSendResult {
  status: number | null;
  code: string | null;
  /** The network error's name when the app could not be reached. */
  error: string | null;
}

/** Posts the bank's webhook body to the app, as Banco Inter would (path secret, `/pix` appended). */
export async function sendMockWebhook(
  baseUrl: string,
  secret: string,
  body: string,
  fetchImpl: typeof fetch = fetch,
): Promise<WebhookSendResult> {
  const url = `${baseUrl.replace(/\/+$/, "")}/api/webhooks/inter/${encodeURIComponent(secret)}/pix`;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    let code: string | null = null;
    try {
      code = ((await response.json()) as { code?: string }).code ?? null;
    } catch {
      code = null;
    }
    return { status: response.status, code, error: null };
  } catch (error) {
    return { status: null, code: null, error: (error as Error).name };
  }
}
