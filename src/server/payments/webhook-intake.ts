/**
 * The Pix webhook's work (B-24b, docs/BACKEND.md §4.4 "Pix webhook"), kept
 * apart from the HTTP route so it is tested on a real database:
 *
 * 1. The delivery is checked by the provider (`parseWebhook`: the shared
 *    secret from the URL path, the client certificate the proxy verified on
 *    the real bank, the BCB body). A refused delivery books nothing. A wrong
 *    or missing secret is only logged (the route is public, so a stranger's
 *    call must not write to the journal); a delivery with the right secret
 *    but no verified certificate or a bad body is journalled once
 *    (`webhook_received`, result `error`).
 * 2. Each entry is confirmed with the bank (`getReceivedPix`) and the bank's
 *    own record is booked (`bookPix`), never the delivered text: a forged or
 *    altered delivery cannot mark an order paid. An entry the bank does not
 *    know is skipped (the reconcile job B-25a looks again).
 * 3. If the bank could not be asked (down, 5xx) the answer is 503, so the bank
 *    retries the delivery; entries booked meanwhile are repeats then, and a
 *    repeat books nothing (invariant 4).
 * 4. One `webhook_received` entry sums up the delivery (counts, never the
 *    body or payer data).
 *
 * The owner's Telegram message is sent by the caller after the answer
 * (`queuePixNotifications`, B-32a: the notification queue), so it never delays
 * or fails the webhook.
 */
import { formatMoney } from "@/lib/format";
import { recordAuditEvent } from "@/server/audit/journal";
import { systemContext } from "@/server/audit/context";
import type { DbExecutor } from "@/server/audit/types";
import { AccrualError } from "@/server/payouts/accrual";
import { bookPix, BookingError, type BookingOutcome } from "./booking";
import { PixError } from "./errors";
import type { PixProvider, PixWebhookDelivery, ReceivedPix } from "./types";

export interface BookedPix {
  pix: ReceivedPix;
  outcome: BookingOutcome;
}

export interface WebhookIntakeResult {
  /** HTTP status for the bank: 200 handled, 400 malformed, 401 refused, 503 retry later. */
  status: 200 | 400 | 401 | 503;
  code: "OK" | "WEBHOOK_UNAUTHORIZED" | "WEBHOOK_INVALID" | "RETRY";
  received: number;
  booked: BookedPix[];
  /** EndToEndIds the bank did not confirm (unknown to it, or another record). */
  unconfirmed: string[];
  /** EndToEndIds left for the bank's retry (the bank could not be asked, or a setting is broken). */
  retry: string[];
  /** Entries left out because they cannot be read (B-47 S3), by `UnreadablePix.ref`. */
  unreadable: string[];
}

const ctx = systemContext("webhook");

/**
 * Set by the reverse proxy after it verified Banco Inter's client certificate
 * (mTLS ends there, BACKEND §6; nginx `$ssl_client_verify` = `SUCCESS`). The
 * proxy must overwrite it on every request, so no caller can send it (B-25b).
 */
export const CLIENT_CERT_HEADER = "x-client-verify";

/** Handles one delivery. Throws only on a database error (the route answers 500, the bank retries). */
export async function receivePixWebhook(
  db: DbExecutor,
  provider: PixProvider,
  delivery: PixWebhookDelivery,
  now: Date = new Date(),
): Promise<WebhookIntakeResult> {
  let entries: ReceivedPix[];
  let duplicatesDropped = 0;
  let unreadable: string[] = [];
  try {
    const batch = provider.parseWebhook(delivery);
    entries = batch.payments;
    duplicatesDropped = batch.duplicatesDropped;
    unreadable = (batch.unreadable ?? []).map((u) => u.ref);
  } catch (error) {
    if (
      !(error instanceof PixError) ||
      (error.code !== "WEBHOOK_UNAUTHORIZED" && error.code !== "WEBHOOK_INVALID")
    )
      throw error;
    const unauthorized = error.code === "WEBHOOK_UNAUTHORIZED";
    const refused: WebhookIntakeResult = {
      status: unauthorized ? 401 : 400,
      code: error.code,
      received: 0,
      booked: [],
      unconfirmed: [],
      retry: [],
      unreadable: [],
    };
    // The route is public: anyone can call it with a made-up secret. Such a call is only logged,
    // never journalled, so nobody outside can fill the append-only journal. A delivery that knows
    // the secret but fails the certificate or the body is journalled: the bank or a leaked secret.
    if (unauthorized && error.details.check === "secret") {
      console.warn("[pix] webhook refused: wrong or missing secret");
      return refused;
    }
    await recordAuditEvent(db, ctx, {
      section: "finance",
      action: "webhook_received",
      entityType: "pix_webhook",
      summaryRu: unauthorized
        ? "Отклонено уведомление о Pix: неверная подпись или сертификат"
        : "Отклонено уведомление о Pix: неверный формат",
      diff: { after: { provider: provider.name, bytes: delivery.body.length } },
      result: "error",
      errorCode: error.code,
    });
    return refused;
  }

  const booked: BookedPix[] = [];
  const unconfirmed: string[] = [];
  const retry: string[] = [];
  for (const entry of entries) {
    let confirmed: ReceivedPix | null;
    try {
      confirmed = await provider.getReceivedPix(entry.e2eId);
    } catch (error) {
      if (error instanceof PixError && error.retryable) retry.push(entry.e2eId);
      else {
        console.error("[pix] webhook entry not confirmed:", errorLabel(error));
        unconfirmed.push(entry.e2eId);
      }
      continue;
    }
    if (!confirmed || confirmed.e2eId !== entry.e2eId) {
      unconfirmed.push(entry.e2eId);
      continue;
    }
    try {
      const outcome = await bookPix(db, ctx, confirmed, { provider: provider.name, source: "webhook" }, now);
      booked.push({ pix: confirmed, outcome });
    } catch (error) {
      if (error instanceof BookingError) unconfirmed.push(entry.e2eId);
      else if (error instanceof AccrualError) retry.push(entry.e2eId);
      else throw error;
      console.error("[pix] webhook entry not booked:", errorLabel(error));
    }
  }

  const count = (kind: BookingOutcome["kind"]) => booked.filter((b) => b.outcome.kind === kind).length;
  const total = booked
    .filter((b) => b.outcome.kind !== "duplicate")
    .reduce((sum, b) => sum + b.pix.amountCents, 0);
  const parts = [
    `${entries.length} шт.`,
    count("booked") > 0 ? `по заказам ${count("booked")}` : null,
    count("unmatched") > 0 ? `без заказа ${count("unmatched")}` : null,
    count("duplicate") > 0 ? `повторы ${count("duplicate")}` : null,
    unconfirmed.length > 0 ? `банк не подтвердил ${unconfirmed.length}` : null,
    retry.length > 0 ? `ждут повтора ${retry.length}` : null,
    unreadable.length > 0 ? `запись банка не прочитать ${unreadable.length}` : null,
  ].filter(Boolean);
  await recordAuditEvent(db, ctx, {
    section: "finance",
    action: "webhook_received",
    entityType: "pix_webhook",
    summaryRu: `Уведомление о Pix: ${parts.join(", ")}${total > 0 ? `, новых ${formatMoney(total)}` : ""}`,
    diff: {
      after: {
        provider: provider.name,
        entries: entries.length,
        duplicatesDropped,
        booked: count("booked"),
        unmatched: count("unmatched"),
        repeats: count("duplicate"),
        unconfirmed,
        retry,
        // B-47 S3: left out so the rest is booked; the reconcile lists them again and journals them once.
        unreadable,
      },
    },
    result: unconfirmed.length > 0 || retry.length > 0 || unreadable.length > 0 ? "error" : "ok",
    errorCode:
      retry.length > 0
        ? "RETRY"
        : unconfirmed.length > 0
          ? "UNCONFIRMED"
          : unreadable.length > 0
            ? "UNREADABLE"
            : null,
  });

  return {
    status: retry.length > 0 ? 503 : 200,
    code: retry.length > 0 ? "RETRY" : "OK",
    received: entries.length,
    booked,
    unconfirmed,
    retry,
    unreadable,
  };
}

/** A log label without the error's details. */
function errorLabel(error: unknown): string {
  if (error instanceof PixError || error instanceof BookingError || error instanceof AccrualError)
    return `${error.name} ${error.code}`;
  return error instanceof Error ? error.name : "unknown error";
}
