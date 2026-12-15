import { describe, expect, it } from "vitest";
import { services } from "@/demo/pricing";
import { calculateQuote, suggestUpsells, unitPriceCents } from "./calc";
import { demoPriceList, findServiceIn, offeredServices, stepsInForce, type PriceList } from "./price-list";

const tv = services[0];

describe("price list", () => {
  it("the demo list offers every service and step", () => {
    expect(offeredServices(demoPriceList)).toHaveLength(services.length);
    expect(stepsInForce(demoPriceList)).toEqual(["base", "plus20", "plus40", "plus60"]);
    expect(findServiceIn(demoPriceList, tv.id)).toBe(tv);
  });

  it("prices with the list it is given", () => {
    const list: PriceList = {
      services: [
        { ...tv, basePriceCents: 50_000 },
        { ...services[1], inactive: true },
      ],
      steps: { base: 10_000, plus20: 11_000 },
      defaultStep: "base",
    };
    expect(stepsInForce(list)).toEqual(["base", "plus20"]);
    expect(offeredServices(list).map((s) => s.id)).toEqual([tv.id]);
    expect(unitPriceCents(list.services[0], "B2C", "plus20", list)).toBe(55_000);
    const input = {
      channel: "B2C" as const,
      priceStep: "base" as const,
      // A saved draft may still name a service no longer offered: it prices.
      items: [
        { serviceId: tv.id, qty: 1 },
        { serviceId: services[1].id, qty: 1 },
      ],
      modifiers: { highCeiling: false, porcelainPoints: 0, urgent: false },
      travelFeeCents: 0,
    };
    expect(calculateQuote(input, undefined, list).itemsSubtotalCents).toBe(
      50_000 + services[1].basePriceCents,
    );
    // ...but is never suggested.
    expect(suggestUpsells(input, undefined, list).every((u) => !u.service.inactive)).toBe(true);
  });
});
