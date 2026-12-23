import { describe, expect, it } from "vitest";
import { calculateQuote } from "./calc";
import { demoQuoteSource } from "@/server/repositories/demo";
import type { PriceStepId } from "@/demo/pricing";
import { clientMessage, getQuoteContext as contextOf, quoteHref, whatsappLink } from "./model";

/** The quote context of a demo order, as the page builds it. */
function getQuoteContext(id: string, weekStep?: PriceStepId) {
  const source = demoQuoteSource(id);
  return source ? contextOf(source, weekStep) : null;
}

describe("quote model", () => {
  it("opens the seeded draft of Patrícia, #0151", () => {
    const ctx = getQuoteContext("0151")!;
    expect(ctx.client.firstName).toBe("Patrícia");
    expect(ctx.seed.items).toHaveLength(2);
  });

  it("builds an empty draft for other orders, with B2B pricing for B2B clients", () => {
    const ctx = getQuoteContext("0152")!;
    expect(ctx.seed.items).toEqual([]);
    expect(ctx.seed.priceStep).toBe("b2b");
    expect(getQuoteContext("9999")).toBeNull();
  });

  it("prices new B2C quotes at the step of the week; seeded and B2B quotes keep theirs", () => {
    expect(getQuoteContext("0150")!.seed.priceStep).toBe("base");
    expect(getQuoteContext("0150", "plus20")!.seed.priceStep).toBe("plus20");
    expect(getQuoteContext("0151", "plus20")!.seed.priceStep).toBe("base");
    expect(getQuoteContext("0152", "plus20")!.seed.priceStep).toBe("b2b");
  });

  it("has a route for every order", () => {
    expect(quoteHref("#0142")).toBe("/orders/quote/0142");
  });

  it("writes the PT-BR message of the mockup", () => {
    const ctx = getQuoteContext("0151")!;
    const total = calculateQuote({
      channel: "B2C",
      priceStep: "base",
      items: ctx.seed.items,
      modifiers: ctx.seed.modifiers,
      travelFeeCents: 0,
    }).totalCents;
    expect(clientMessage("Patrícia", ctx.seed.items, total, ctx.seed.slotsPt)).toBe(
      'Olá, Patrícia! Segue o orçamento da Casa Prumo para instalar a TV 65" com cabos embutidos e a persiana rolô da sala: R$ 530,00. O PDF com os detalhes está no link abaixo. Posso reservar quarta às 9h ou quinta às 14h para você?',
    );
  });

  it("a washing-only quote: area × price per m², and the message says «lavar» (B-50)", () => {
    const items = [{ serviceId: "house-facade-wash", qty: 120 }];
    const totals = calculateQuote({
      channel: "B2C",
      priceStep: "plus20",
      items,
      modifiers: { highCeiling: false, porcelainPoints: 0, urgent: false },
      travelFeeCents: 0,
    });
    // R$ 12,00 + 20 % = R$ 14,40 per m², × 120 m².
    expect(totals.lines[0].unitPriceCents).toBe(1_440);
    expect(totals.totalCents).toBe(172_800);
    expect(clientMessage("Ana", items, totals.totalCents, "quarta às 9h")).toBe(
      "Olá, Ana! Segue o orçamento da Casa Prumo para lavar a fachada da casa com alta pressão: R$ 1.728,00. O PDF com os detalhes está no link abaixo. Posso reservar quarta às 9h para você?",
    );
  });

  it("encodes the wa.me text", () => {
    expect(whatsappLink("Olá & até")).toBe("https://wa.me/?text=Ol%C3%A1%20%26%20at%C3%A9");
  });
});
