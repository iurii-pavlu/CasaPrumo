/**
 * The quote calculator's order, client and saved draft from PostgreSQL
 * (B-06a), in the shape the Phase A screen reads (`QuoteSource`).
 */
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import { noModifiers, travelByCity, type QuoteModifiers, type QuoteSeed } from "@/demo/quotes";
import type { QuoteSource, ServerDraftState } from "@/features/quote/data";
import type { DbExecutor } from "@/server/audit/types";
import { boardStatus } from "./orders";
import { citySlugs, displayPhone, localDate, orderNumber, sourceLabel, typed } from "./shared";

/** Slots offered at the end of the client message until the schedule offers free ones (B-17). */
const DEFAULT_SLOTS_PT = "quarta às 9h ou quinta às 14h";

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

export async function loadQuoteSource(db: DbExecutor, id: string): Promise<QuoteSource | null> {
  if (!/^\d{1,9}$/.test(id)) return null;
  const [row] = await db
    .select({ order: schema.orders, client: schema.clients, lead: schema.leads })
    .from(schema.orders)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
    .leftJoin(schema.leads, eq(schema.leads.id, schema.orders.leadId))
    .where(and(eq(schema.orders.number, Number(id)), isNull(schema.orders.deletedAt)))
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
  // The draft the owner saved: the order's newest quote, if it is not sent yet (as saving and the PDF read it).
  const draft = quoteRows[0]?.quote.sentAt === null ? quoteRows[0] : undefined;

  const travel = travelByCity[cityId] ?? null;
  let saved: QuoteSeed | null = null;
  let serverDraft: ServerDraftState | null = null;
  if (draft) {
    const now = Date.now();
    serverDraft = {
      message: draft.quote.clientMessage,
      followUp: draft.quote.followUp,
      // A price-test step that ended (or has not started) no longer prices this draft (B-17a).
      stepEnded: draft.stepFrom.getTime() > now || (draft.stepTo !== null && draft.stepTo.getTime() <= now),
    };
    const items = await db
      .select({ item: schema.quoteItems, code: schema.services.code })
      .from(schema.quoteItems)
      .innerJoin(schema.services, eq(schema.services.id, schema.quoteItems.serviceId))
      .where(eq(schema.quoteItems.quoteId, draft.quote.id))
      .orderBy(asc(schema.quoteItems.position));
    saved = {
      orderNumber: orderNumber(order.number),
      title: typed(order.title),
      priceStep: draft.step,
      items: items.map(({ item, code }) => ({
        serviceId: code,
        qty: item.qty,
        ...(item.note && { note: typed(item.note) }),
        ...(item.ptPhrase && { ptPhrase: item.ptPhrase }),
      })),
      modifiers: modifiersOf(draft.quote.modifiers),
      travel: {
        cityId,
        date: travel?.date ?? localDate(draft.quote.createdAt),
        feeCents: draft.quote.travelFeeCents,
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
    server: { draft: serverDraft },
  };
}
