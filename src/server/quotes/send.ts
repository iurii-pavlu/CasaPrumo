/**
 * Sending a quote to WhatsApp (B-17b, docs/BACKEND.md §4.2). Nothing is sent
 * by the app: the server prepares the chat and the owner sends it in
 * WhatsApp. In one transaction with its journal entry it checks the draft is
 * at today's prices (B-17a), takes its PDF (B-16, made or reused), marks the
 * quote sent (`sent_at`, `valid_until` = the PDF's "Válido até"), moves a
 * new lead to "quote sent", builds the PT-BR text (the owner's edited message
 * or the `orcamento` text, then the PDF link) and its wa.me link, and keeps
 * both in `message_queue` as the message log. Sending again a quote already
 * sent writes nothing and returns the chat prepared the first time.
 */
import { and, asc, desc, eq, gte, isNull } from "drizzle-orm";
import { clients, messageQueue, orders, quoteItems, quotes, services } from "@/db/schema";
import {
  DEFAULT_SLOTS_PT,
  messageNamesTotal,
  quoteMessagePt,
  waMeLink,
  withPdfLink,
} from "@/features/quote/message";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { withAudit } from "@/server/audit/journal";
import type { AuditContext } from "@/server/audit/types";
import { localDate } from "@/server/repositories/db/shared";
import { QuoteError } from "./errors";
import { loadQuotePdfSource, orderLabel } from "./pdf/data";
import { assertCanIssue, issuePdfFor, type QuotePdfDeps } from "./pdf/service";
import type { QuoteDb } from "./types";

export interface SentQuote {
  quoteId: string;
  orderNumber: number;
  totalCents: number;
  sentAt: Date;
  validUntil: Date;
  /** The text the client gets, the PDF link at its end. */
  text: string;
  /** https://wa.me/<number>?text=… */
  waLink: string;
  /** The `message_queue` row of the chat. */
  messageId: string;
  /** True when the quote was sent before and nothing was written now. */
  alreadySent: boolean;
}

/** Carries a send that only repeats an earlier one out of `withAudit`, which commits nothing without an entry. */
class AlreadySent extends Error {
  constructor(readonly sent: SentQuote) {
    super("The quote was already sent");
  }
}

/** The chat prepared when the quote was sent: the newest service message of the order since then. */
async function chatOf(tx: QuoteDb, orderId: string, sentAt: Date) {
  const [row] = await tx
    .select({ id: messageQueue.id, text: messageQueue.renderedText, waLink: messageQueue.waLink })
    .from(messageQueue)
    .where(
      and(
        eq(messageQueue.orderId, orderId),
        eq(messageQueue.kind, "service"),
        gte(messageQueue.createdAt, sentAt),
      ),
    )
    .orderBy(desc(messageQueue.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Sends the newest quote of order `orderNumber`. Throws QuoteError: FORBIDDEN,
 * QUOTE_NOT_FOUND, QUOTE_EMPTY, QUOTE_OUTDATED (save the draft again),
 * QUOTE_MESSAGE_TOTAL (the edited message names another total), ORDER_CLOSED,
 * SETTINGS_INVALID, QUOTE_TOTALS_MISMATCH, PDF_FILE_MISSING.
 */
export async function sendQuote(
  deps: QuotePdfDeps,
  context: AuditContext,
  actorId: string,
  orderNumber: number,
  now: Date = new Date(),
): Promise<SentQuote> {
  try {
    return await withAudit(deps.db, context, async (tx, audit) => {
      await assertCanIssue(tx, actorId);
      // Locks the quote row: a save, a PDF or another send of this quote waits for this one.
      const source = await loadQuotePdfSource(tx, orderNumber, now);
      if (!source) throw new QuoteError("QUOTE_NOT_FOUND", "This order has no quote", { orderNumber });
      const { quote } = source;
      const [order] = await tx
        .select({
          id: orders.id,
          status: orders.status,
          clientId: orders.clientId,
          clientName: clients.name,
          phone: clients.phoneE164,
        })
        .from(orders)
        .innerJoin(clients, eq(clients.id, orders.clientId))
        .where(eq(orders.id, quote.orderId));

      if (quote.sentAt && quote.validUntil) {
        const chat = await chatOf(tx, order.id, quote.sentAt);
        if (!chat)
          throw new QuoteError("QUOTE_ALREADY_SENT", "The quote was sent without a prepared chat", {
            quoteId: quote.id,
          });
        throw new AlreadySent({
          quoteId: quote.id,
          orderNumber,
          totalCents: quote.totalCents,
          sentAt: quote.sentAt,
          validUntil: quote.validUntil,
          text: chat.text,
          waLink: chat.waLink,
          messageId: chat.id,
          alreadySent: true,
        });
      }

      // Checks today's prices (QUOTE_OUTDATED), makes or reuses the PDF, journals the export.
      const pdf = await issuePdfFor(tx, audit, deps, source, actorId, now);

      // An edited message keeps what the owner typed; it must still name the total the server saved.
      let message = quote.clientMessage;
      if (message !== null && !messageNamesTotal(message, quote.totalCents))
        throw new QuoteError("QUOTE_MESSAGE_TOTAL", "The edited message does not name the quote's total", {
          totalCents: quote.totalCents,
        });

      if (message === null) {
        const items = await tx
          .select({ phrase: quoteItems.ptPhrase, servicePhrase: services.ptPhrase })
          .from(quoteItems)
          .innerJoin(services, eq(services.id, quoteItems.serviceId))
          .where(eq(quoteItems.quoteId, quote.id))
          .orderBy(asc(quoteItems.position));
        message = quoteMessagePt(
          order.clientName,
          // The same phrases as the screen's preview (`clientMessage`).
          items.map((i) => i.phrase ?? i.servicePhrase ?? ""),
          quote.totalCents,
          DEFAULT_SLOTS_PT,
        );
      }
      const text = withPdfLink(message, pdf.clientLink);
      const waLink = waMeLink(order.phone, text);

      await tx
        .update(quotes)
        .set({ sentAt: now, validUntil: pdf.validUntil })
        .where(and(eq(quotes.id, quote.id), isNull(quotes.sentAt)));
      const movedToSent = order.status === "new_lead";
      if (movedToSent) await tx.update(orders).set({ status: "quote_sent" }).where(eq(orders.id, order.id));
      const [chat] = await tx
        .insert(messageQueue)
        .values({
          clientId: order.clientId,
          orderId: order.id,
          kind: "service",
          renderedText: text,
          waLink,
          status: "prepared",
          createdBy: actorId,
          createdAt: now,
        })
        .returning({ id: messageQueue.id });

      const label = orderLabel(orderNumber);
      audit.record({
        section: "orders",
        action: "send_prepared",
        entityType: "quote",
        entityId: quote.id,
        summaryRu: `Смета заказа ${label} подготовлена к отправке в WhatsApp: ${formatMoney(quote.totalCents)}, действует до ${formatDate(localDate(pdf.validUntil))}`,
        // The text and the phone stay out of the journal: the message log keeps them.
        diff: {
          before: { sentAt: null, orderStatus: order.status },
          after: {
            sentAt: now.toISOString(),
            validUntil: pdf.validUntil.toISOString(),
            totalCents: quote.totalCents,
            fileId: pdf.fileId,
            messageId: chat.id,
            messageEdited: quote.clientMessage !== null,
            followUp: quote.followUp,
            orderStatus: movedToSent ? "quote_sent" : order.status,
          },
        },
      });

      return {
        quoteId: quote.id,
        orderNumber,
        totalCents: quote.totalCents,
        sentAt: now,
        validUntil: pdf.validUntil,
        text,
        waLink,
        messageId: chat.id,
        alreadySent: false,
      };
    });
  } catch (error) {
    if (error instanceof AlreadySent) return error.sent;
    throw error;
  }
}
