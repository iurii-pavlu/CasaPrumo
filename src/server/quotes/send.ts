/**
 * Sending a quote to WhatsApp (B-17b, docs/BACKEND.md §4.2). Nothing is sent
 * by the app: the server prepares the chat and the owner sends it in
 * WhatsApp. In one transaction with its journal entry it checks the draft is
 * at today's prices (B-17a), takes its PDF (B-16, made or reused), marks the
 * quote sent (`sent_at`, `valid_until` = the PDF's "Válido até"), moves a
 * new lead to "quote sent", builds the PT-BR text (the owner's edited message
 * or the `orcamento` text, then the PDF link) and its wa.me link, and keeps
 * both in `message_queue` as the message log, and plans the +24 h / +72 h
 * follow-ups inside the working hours when the quote asks for them (B-18).
 * Sending again a quote already sent writes nothing and returns the text
 * prepared the first time, in a chat with the client's phone as it is now
 * (C-29): a number that changed since may belong to someone else. The message
 * log keeps the link of the first send. «Открыть чат WhatsApp» on a sent quote
 * (`openSentQuoteChat`) opens the same chat and writes its journal entry only.
 */
import { and, asc, eq, isNotNull, isNull, ne } from "drizzle-orm";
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
import { WORKING_HOURS_KEY } from "@/features/orders/follow-up-schedule";
import { withAudit } from "@/server/audit/journal";
import { FollowUpError, planFollowUps } from "@/server/follow-ups/service";
import type { AuditContext } from "@/server/audit/types";
import { ERASED_MESSAGE } from "@/server/messaging/erased";
import { recordOrderStep } from "@/server/metrics/events";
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

/** The chat prepared when the quote was sent (its `message_queue` row, B-17b); none once the client is erased. */
async function chatOf(tx: QuoteDb, quoteId: string) {
  const [row] = await tx
    .select({ id: messageQueue.id, text: messageQueue.renderedText })
    .from(messageQueue)
    .where(
      and(
        eq(messageQueue.quoteId, quoteId),
        eq(messageQueue.kind, "service"),
        ne(messageQueue.waLink, ERASED_MESSAGE.waLink),
      ),
    )
    .orderBy(asc(messageQueue.createdAt))
    .limit(1);
  return row ?? null;
}

/** The quote the screen saved and the total it showed: only that goes out. */
export interface ExpectedQuote {
  quoteId: string;
  totalCents: number;
}

/**
 * Sends the newest quote of order `orderNumber`, if it is `expected.quoteId`
 * at `expected.totalCents`. Throws QuoteError: FORBIDDEN, ORDER_NOT_FOUND,
 * QUOTE_NOT_FOUND, QUOTE_CHANGED (another quote or total than the screen
 * showed), QUOTE_EMPTY, QUOTE_OUTDATED (save the draft again),
 * QUOTE_MESSAGE_TOTAL (the edited message names another total),
 * QUOTE_EXPIRED (sent before and no longer valid: make a new one),
 * QUOTE_ALREADY_SENT (sent without a prepared chat), ORDER_CLOSED,
 * SETTINGS_INVALID, QUOTE_TOTALS_MISMATCH, PDF_FILE_MISSING.
 */
export async function sendQuote(
  deps: QuotePdfDeps,
  context: AuditContext,
  actorId: string,
  orderNumber: number,
  expected: ExpectedQuote,
  now: Date = new Date(),
): Promise<SentQuote> {
  try {
    return await withAudit(deps.db, context, async (tx, audit) => {
      await assertCanIssue(tx, actorId);
      // The order first, then its quote, as a save locks them: a save and a send of one
      // order wait for each other instead of deadlocking, and no new draft appears meanwhile.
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
        .where(and(eq(orders.number, orderNumber), isNull(orders.deletedAt)))
        .for("update", { of: orders });
      if (!order) throw new QuoteError("ORDER_NOT_FOUND", "Order not found", { orderNumber });
      const source = await loadQuotePdfSource(tx, orderNumber, now);
      if (!source) throw new QuoteError("QUOTE_NOT_FOUND", "This order has no quote", { orderNumber });
      const { quote } = source;
      if (quote.id !== expected.quoteId || quote.totalCents !== expected.totalCents)
        throw new QuoteError("QUOTE_CHANGED", "The quote changed since the screen showed it", {
          totalCents: quote.totalCents,
        });

      if (quote.sentAt) {
        if (!quote.validUntil || quote.validUntil.getTime() <= now.getTime())
          throw new QuoteError("QUOTE_EXPIRED", "The sent quote is no longer valid; make a new one", {
            validUntil: quote.validUntil?.toISOString() ?? null,
          });
        const chat = await chatOf(tx, quote.id);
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
          waLink: waMeLink(order.phone, chat.text),
          messageId: chat.id,
          alreadySent: true,
        });
      }

      // An edited message keeps what the owner typed; it must still name the total the server
      // saved. Checked before the PDF, so a refused send leaves no file behind.
      let message = quote.clientMessage;
      if (message !== null && !messageNamesTotal(message, quote.totalCents))
        throw new QuoteError("QUOTE_MESSAGE_TOTAL", "The edited message does not name the quote's total", {
          totalCents: quote.totalCents,
        });

      // Checks today's prices (QUOTE_OUTDATED), makes the PDF (or reuses today's), journals the export.
      // The client gets the whole validity: a draft PDF of an earlier day is made again.
      const pdf = await issuePdfFor(tx, audit, deps, source, actorId, now, { madeToday: true });

      if (message === null) {
        const items = await tx
          .select({
            phrase: quoteItems.ptPhrase,
            servicePhrase: services.ptPhrase,
            work: services.work,
          })
          .from(quoteItems)
          .innerJoin(services, eq(services.id, quoteItems.serviceId))
          .where(eq(quoteItems.quoteId, quote.id))
          .orderBy(asc(quoteItems.position));
        message = quoteMessagePt(
          order.clientName,
          // The same phrases as the screen's preview (`clientMessage`).
          items.map((i) => ({
            phrase: i.phrase ?? i.servicePhrase ?? "",
            washing: i.work === "washing",
          })),
          quote.totalCents,
          DEFAULT_SLOTS_PT,
        );
      }
      const text = withPdfLink(message, pdf.clientLink);
      const waLink = waMeLink(order.phone, text);

      const marked = await tx
        .update(quotes)
        .set({ sentAt: now, validUntil: pdf.validUntil })
        .where(and(eq(quotes.id, quote.id), isNull(quotes.sentAt)))
        .returning({ id: quotes.id });
      if (marked.length !== 1) throw new Error(`quote ${quote.id} was not marked sent`);
      // Only a new lead moves on; the order is locked, so the status read above is current.
      const moved = await tx
        .update(orders)
        .set({ status: "quote_sent" })
        .where(and(eq(orders.id, order.id), eq(orders.status, "new_lead")))
        .returning({ status: orders.status });
      const statusAfter = moved[0]?.status ?? order.status;
      // The order's first quote sent is its funnel step (B-34); a later quote is not counted again.
      await recordOrderStep(tx, order.id, "quote_sent", now);
      const [chat] = await tx
        .insert(messageQueue)
        .values({
          clientId: order.clientId,
          orderId: order.id,
          quoteId: quote.id,
          kind: "service",
          renderedText: text,
          waLink,
          status: "prepared",
          createdBy: actorId,
          createdAt: now,
        })
        .returning({ id: messageQueue.id });
      // +24 h and +72 h reminders inside the working hours, unless the owner turned them off (B-18).
      if (quote.followUp)
        try {
          await planFollowUps(tx, audit, { id: quote.id, orderId: order.id, orderNumber }, now);
        } catch (error) {
          if (error instanceof FollowUpError && error.code === "SETTINGS_INVALID")
            throw new QuoteError("SETTINGS_INVALID", error.message, { key: WORKING_HOURS_KEY });
          throw error;
        }

      const label = orderLabel(orderNumber);
      audit.record({
        section: "orders",
        action: "send_prepared",
        entityType: "quote",
        entityId: quote.id,
        summaryRu: `Смета заказа ${label} подготовлена к отправке в WhatsApp: ${formatMoney(quote.totalCents)}, действует до ${formatDate(localDate(pdf.validUntil))}`,
        // The text, the client's name and the phone stay out of the journal: the message log keeps them.
        diff: {
          before: { sentAt: null, validUntil: null, orderStatus: order.status },
          after: {
            sentAt: now.toISOString(),
            validUntil: pdf.validUntil.toISOString(),
            totalCents: quote.totalCents,
            fileId: pdf.fileId,
            messageId: chat.id,
            messageEdited: quote.clientMessage !== null,
            followUp: quote.followUp,
            orderStatus: statusAfter,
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

/**
 * «Открыть чат WhatsApp» on a quote already sent (C-29): the text prepared
 * when it was sent, in a chat with the client's phone as it is now. Writes
 * only its journal entry. Throws QuoteError: FORBIDDEN, ORDER_NOT_FOUND (also
 * when the client was erased), QUOTE_CHANGED (the quote is not this order's
 * sent one, or has no chat).
 */
export async function openSentQuoteChat(
  db: QuoteDb,
  context: AuditContext,
  actorId: string,
  orderNumber: number,
  quoteId: string,
): Promise<{ waLink: string }> {
  return withAudit(db, context, async (tx, audit) => {
    await assertCanIssue(tx, actorId);
    const [order] = await tx
      .select({ id: orders.id, phone: clients.phoneE164 })
      .from(orders)
      .innerJoin(clients, eq(clients.id, orders.clientId))
      .where(and(eq(orders.number, orderNumber), isNull(orders.deletedAt), isNull(clients.deletedAt)));
    if (!order) throw new QuoteError("ORDER_NOT_FOUND", "Order not found", { orderNumber });
    const [quote] = await tx
      .select({ id: quotes.id })
      .from(quotes)
      .where(
        and(
          eq(quotes.id, quoteId),
          eq(quotes.orderId, order.id),
          isNotNull(quotes.sentAt),
          isNull(quotes.deletedAt),
        ),
      );
    const chat = quote ? await chatOf(tx, quote.id) : null;
    if (!chat) throw new QuoteError("QUOTE_CHANGED", "This sent quote has no chat to open", { quoteId });
    audit.record({
      section: "orders",
      action: "send_prepared",
      entityType: "quote",
      entityId: quoteId,
      summaryRu: `Чат со сметой заказа ${orderLabel(orderNumber)} снова открыт в WhatsApp`,
      diff: { after: { messageId: chat.id, repeated: true } },
    });
    return { waLink: waMeLink(order.phone, chat.text) };
  });
}
