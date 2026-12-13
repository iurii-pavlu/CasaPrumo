/**
 * Everything the quote screen needs for one order: the seeded quote when there
 * is one, otherwise an empty draft built from the order (any "Смета" button
 * on the Orders board opens a working calculator).
 */
import { activePriceStep, type PriceStepId } from "@/demo/pricing";
import { clients, orders } from "@/demo/orders";
import {
  noModifiers,
  quotes,
  travelByCity,
  type QuoteItem,
  type QuoteModifiers,
  type QuoteSeed,
} from "@/demo/quotes";
import type { Client, Order } from "@/demo/types";
import type { CompanySettings } from "@/features/settings/company-logic";
import { findService } from "@/demo/pricing";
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

export function quoteIds(): string[] {
  return orders.map((o) => o.number.replace("#", ""));
}

export function quoteHref(orderNumber: string): string {
  return `/orders/quote/${orderNumber.replace("#", "")}`;
}

/**
 * `weekStep` is the price step of the week (Orders → Тест цен); a quote with a
 * seeded draft keeps the step it was priced at.
 */
export function getQuoteContext(id: string, weekStep: PriceStepId = activePriceStep): QuoteContext | null {
  const order = orders.find((o) => o.number === `#${id}`);
  const client = order && clients.find((c) => c.id === order.clientId);
  if (!order || !client) return null;
  const seeded = quotes.find((q) => q.orderNumber === order.number);
  const travel = travelByCity[order.cityId] ?? { date: "2026-12-09", feeCents: 0, costCents: 0 };
  const seed: QuoteSeed = seeded ?? {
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
) {
  const phrases = items.map((i) => i.ptPhrase ?? findService(i.serviceId)?.ptPhrase ?? "");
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
