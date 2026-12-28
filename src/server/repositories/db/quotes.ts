/**
 * The quote calculator's order, client and saved draft from PostgreSQL
 * (B-06a), in the shape the Phase A screen reads (`QuoteSource`).
 */
import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import * as schema from "@/db/schema";
import { noModifiers, travelByCity, type QuoteModifiers, type QuoteSeed } from "@/demo/quotes";
import type { QuoteSource, ServerDraftState, ServerSentState } from "@/features/quote/data";
import { DEFAULT_SLOTS_PT } from "@/features/quote/message";
import type { DbExecutor } from "@/server/audit/types";
import { MarginError } from "@/server/margin/errors";
import { loadOrderMarginContext } from "@/server/margin/inputs";
import { ERASED_MESSAGE } from "@/server/messaging/erased";
import { boardStatus } from "./orders";
import { citySlugs, displayPhone, localDate, orderNumber, sourceLabel, typed } from "./shared";

/** `quotes.modifiers` as stored, read defensively: anything missing is off. */
export function modifiersOf(value: unknown): QuoteModifiers {
  const m = (value && typeof value === "object" ? value : {}) as Partial<
    Record<keyof QuoteModifiers, unknown>
  >;
  return {
    highCeiling: m.highCeiling === true,
    porcelainPoints:
      typeof m.porcelainPoints === "number" && Number.isInteger(m.porcelainPoints) && m.porcelainPoints > 0
        ? m.porcelainPoints
        : noModifiers.porcelainPoints,
    urgent: m.urgent === true,
  };
}

/** Route ids of every order ("0151"). */
export async function quoteIds(db: DbExecutor): Promise<string[]> {
  const rows = await db
    .select({ number: schema.orders.number })
    .from(schema.orders)
    .where(isNull(schema.orders.deletedAt))
    .orderBy(asc(schema.orders.number));
  return rows.map((r) => orderNumber(r.number).slice(1));
}

/**
 * The owner's margin context of the order. A setting or pay model that does
 * not parse leaves the margin out (`marginUnavailable`) instead of failing
 * the whole quote screen (B-19b): the quote is still priced and sent.
 */
async function marginOf(
  db: DbExecutor,
  orderId: string,
  now: Date,
): Promise<Pick<QuoteSource, "margin" | "marginUnavailable">> {
  try {
    return { margin: await loadOrderMarginContext(db, orderId, now) };
  } catch (error) {
    if (!(error instanceof MarginError) || error.code === "NOT_ALLOWED") throw error;
    console.error("[margin] quote screen without margin:", `${error.name} ${error.code}`);
    return { margin: null, marginUnavailable: true };
  }
}

/**
 * The screen's order, client and quote. `withMargin` is true only for the
 * owner (`canSeeMargin`): anyone else's page gets `margin: null`.
 */
export async function loadQuoteSource(
  db: DbExecutor,
  id: string,
  { withMargin = false, now = new Date() }: { withMargin?: boolean; now?: Date } = {},
): Promise<QuoteSource | null> {
  if (!/^\d{1,9}$/.test(id)) return null;
  const [row] = await db
    .select({ order: schema.orders, client: schema.clients, lead: schema.leads })
    .from(schema.orders)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .leftJoin(schema.leads, eq(schema.leads.id, schema.orders.leadId))
    .where(
      and(
        eq(schema.orders.number, Number(id)),
        isNull(schema.orders.deletedAt),
        // The quote screen is about a client: an erased one (LGPD) has none.
        isNull(schema.clients.deletedAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  const { order, client, lead } = row;
  const cities = await citySlugs(db);
  const cityId = cities.get(order.cityId) ?? "blumenau";

  const quoteRows = await db
    .select({
      quote: schema.quotes,
      step: schema.priceSteps.code,
      stepFrom: schema.priceSteps.activeFrom,
      stepTo: schema.priceSteps.activeTo,
    })
    .from(schema.quotes)
    .innerJoin(schema.priceSteps, eq(schema.priceSteps.id, schema.quotes.priceStepId))
    .where(and(eq(schema.quotes.orderId, order.id), isNull(schema.quotes.deletedAt)))
    .orderBy(desc(schema.quotes.createdAt), desc(schema.quotes.id));
  const sent = quoteRows.find((q) => q.quote.sentAt !== null);
  // The quote the screen shows is the order's newest (as saving, the PDF and sending read it):
  // a draft the owner saved, or the quote last sent; editing a sent one starts a new draft.
  const newest = quoteRows[0];
  const draft = newest?.quote.sentAt === null ? newest : undefined;

  const travel = travelByCity[cityId] ?? null;
  let saved: QuoteSeed | null = null;
  let serverDraft: ServerDraftState | null = null;
  let serverSent: ServerSentState | null = null;
  if (draft) {
    serverDraft = {
      message: draft.quote.clientMessage,
      followUp: draft.quote.followUp,
      // A price-test step that ended (or has not started) no longer prices this draft (B-17a).
      stepEnded:
        draft.stepFrom.getTime() > now.getTime() ||
        (draft.stepTo !== null && draft.stepTo.getTime() <= now.getTime()),
    };
  } else if (newest?.quote.sentAt && newest.quote.validUntil) {
    // The chat prepared when it was sent (B-17b): the quote's own message in the log.
    const [chat] = await db
      .select({ waLink: schema.messageQueue.waLink })
      .from(schema.messageQueue)
      .where(
        and(
          eq(schema.messageQueue.quoteId, newest.quote.id),
          eq(schema.messageQueue.kind, "service"),
          ne(schema.messageQueue.waLink, ERASED_MESSAGE.waLink),
        ),
      )
      .orderBy(asc(schema.messageQueue.createdAt))
      .limit(1);
    serverSent = {
      sentAt: newest.quote.sentAt.toISOString(),
      validUntil: newest.quote.validUntil.toISOString(),
      totalCents: newest.quote.totalCents,
      waLink: chat?.waLink ?? null,
    };
  }
  if (newest) {
    const shown = newest;
    const items = await db
      .select({ item: schema.quoteItems, code: schema.services.code })
      .from(schema.quoteItems)
      .innerJoin(schema.services, eq(schema.services.id, schema.quoteItems.serviceId))
      .where(eq(schema.quoteItems.quoteId, shown.quote.id))
      .orderBy(asc(schema.quoteItems.position));
    saved = {
      orderNumber: orderNumber(order.number),
      title: typed(order.title),
      priceStep: shown.step,
      items: items.map(({ item, code }) => ({
        serviceId: code,
        qty: item.qty,
        ...(item.note && { note: typed(item.note) }),
        ...(item.ptPhrase && { ptPhrase: item.ptPhrase }),
      })),
      modifiers: modifiersOf(shown.quote.modifiers),
      travel: {
        cityId,
        date: travel?.date ?? localDate(shown.quote.createdAt),
        feeCents: shown.quote.travelFeeCents,
        costCents: travel?.costCents ?? 0,
      },
      adCostCents: 0,
      slotsPt: DEFAULT_SLOTS_PT,
    };
  }

  return {
    id,
    order: {
      number: orderNumber(order.number),
      clientId: client.id,
      cityId,
      status: boardStatus(order.status),
      title: typed(order.title),
      amountCents: order.finalAmountCents ?? sent?.quote.totalCents ?? null,
      source: sourceLabel(lead?.source ?? client.source, lead?.campaignCode ?? null),
      ...(order.paidAt && { paidAt: localDate(order.paidAt) }),
    },
    client: {
      id: client.id,
      firstName: client.name,
      cityId: cities.get(client.cityId) ?? cityId,
      ...(client.district && { district: client.district }),
      channel: client.channel,
      phoneMasked: displayPhone(client.phoneE164),
      marketingConsent: client.marketingConsent,
    },
    saved,
    travel,
    server: { draft: serverDraft, sent: serverSent },
    ...(withMargin ? await marginOf(db, order.id, now) : { margin: null }),
  };
}
