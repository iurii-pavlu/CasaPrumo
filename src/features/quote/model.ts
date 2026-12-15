/**
 * Everything the quote screen needs for one order: the saved quote when there
 * is one, otherwise an empty draft built from the order (any "Смета" button
 * on the Orders board opens a working calculator). The order, client and
 * saved draft come from the server (`QuoteSource`, B-06a).
 */
import { activePriceStep, type PriceStepId } from "@/demo/pricing";
import { demoPriceList, findServiceIn, type PriceList } from "./price-list";
import { noModifiers, type QuoteItem, type QuoteModifiers, type QuoteSeed } from "@/demo/quotes";
import type { Client, Order } from "@/demo/types";
import type { QuoteSource } from "./data";
import type { CompanySettings } from "@/features/settings/company-logic";
import { formatMoney } from "@/lib/format";

export interface QuoteContext {
  /** Route id: the order number without "#", e.g. "0151". */
  id: string;
  order: Order;
  client: Client;
  seed: QuoteSeed;
}

/** What the owner edits and "Сохранить черновик" keeps. */
export interface QuoteDraft {
  items: QuoteItem[];
  modifiers: QuoteModifiers;
  followUp: boolean;
  /** Edited client message; null keeps the text generated from the items. */
  message: string | null;
}

export function quoteHref(orderNumber: string): string {
  return `/orders/quote/${orderNumber.replace("#", "")}`;
}

/** Route day and travel of a city with none set. */
const noTravel = { date: "2026-12-09", feeCents: 0, costCents: 0 };

/**
 * `weekStep` is the price step of the week (Orders → Тест цен); a quote with a
 * saved draft keeps the step it was priced at.
 */
export function getQuoteContext(source: QuoteSource, weekStep: PriceStepId = activePriceStep): QuoteContext {
  const { id, order, client } = source;
  const travel = source.travel ?? noTravel;
  const seed: QuoteSeed = source.saved ?? {
    orderNumber: order.number,
    title: order.title,
    priceStep: client.channel === "B2B" ? "b2b" : weekStep,
    items: [],
    modifiers: noModifiers,
    travel: { cityId: order.cityId, ...travel },
    adCostCents: 0,
    slotsPt: "quarta às 9h ou quinta às 14h",
  };
  return { id, order, client, seed };
}

/**
 * The travel fee and cost of the order's city as set in Settings → Компания
 * (A-28a); the route day stays the seed's. A city without a setting keeps
 * the seed values.
 */
export function withCompanyTravel(ctx: QuoteContext, settings: CompanySettings): QuoteContext {
  const travel = settings.travel[ctx.seed.travel.cityId];
  if (!travel) return ctx;
  return { ...ctx, seed: { ...ctx.seed, travel: { ...ctx.seed.travel, ...travel } } };
}

export function initialDraft(seed: QuoteSeed): QuoteDraft {
  return { items: seed.items, modifiers: seed.modifiers, followUp: true, message: null };
}

/** Joins phrases the Portuguese way: "a, b e c". */
function joinPt(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} e ${parts.at(-1)}`;
}

/**
 * Client message from the `orcamento` template (PT-BR, client-facing;
 * Phase B reads it from `message_templates`).
 */
export function clientMessage(
  firstName: string,
  items: readonly QuoteItem[],
  totalCents: number,
  slotsPt: string,
  list: PriceList = demoPriceList,
) {
  const phrases = items.map((i) => i.ptPhrase ?? findServiceIn(list, i.serviceId)?.ptPhrase ?? "");
  return (
    `Olá, ${firstName}! Segue o orçamento da Casa Prumo para instalar ${joinPt(phrases)}: ` +
    `${formatMoney(totalCents)}. O PDF com os detalhes está no link abaixo. ` +
    `Posso reservar ${slotsPt} para você?`
  );
}

/** wa.me link with the prefilled text; Phase A shows it instead of opening it. */
export function whatsappLink(message: string): string {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}
