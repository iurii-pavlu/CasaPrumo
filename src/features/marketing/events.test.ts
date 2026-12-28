import { describe, expect, it } from "vitest";
import { eventHref, FEED_MAX, neededPerWeek, shownEvents, type LiveEvent } from "./events";

const base = { id: "e", date: "2027-03-15", cityId: null } as const;
const facts = { client: "Cliente Teste", title: "Suporte de TV", order: "#0145" } as const;
const source = { ru: "IG реклама", "pt-BR": "Anúncio IG" };

describe("eventHref", () => {
  it("opens the order, the case or the jobs", () => {
    const lead: LiveEvent = { ...base, ...facts, type: "lead", district: null, source, noPhoneYet: false };
    expect(eventHref(lead)).toBe("/orders?order=0145");
    expect(
      eventHref({
        ...base,
        ...facts,
        type: "complaint",
        caseId: "c-1",
        description: "x",
        dueAt: "2027-03-16T12:00:00Z",
        overdue: false,
      }),
    ).toBe("/orders?tab=cases&case=c-1");
    const risk = { ...base, type: "risk", label: source, current: 1, target: 15, perWeek: 2 } as const;
    expect(eventHref({ ...risk, metric: "five_star_reviews" })).toBe("/jobs");
    // Its action opens the campaigns on the same screen.
    expect(eventHref({ ...risk, metric: "ig_ads_leads" })).toBeNull();
  });

  it("has nothing to open for a lead without an order", () => {
    expect(
      eventHref({
        ...base,
        type: "lead",
        client: null,
        title: null,
        order: null,
        district: null,
        source,
        noPhoneYet: true,
      }),
    ).toBeNull();
  });
});

describe("neededPerWeek", () => {
  it("spreads what is missing over the weeks left, rounded up", () => {
    // 11 left in 21 days (3 weeks): 3.67 → 4.
    expect(neededPerWeek(4, 15, "2027-02-18", "2027-03-10")).toBe(4);
    expect(neededPerWeek(9, 15, "2027-02-18", "2027-03-10")).toBe(2);
  });

  it("asks for all of it in the last week and never less than zero", () => {
    expect(neededPerWeek(12, 15, "2027-03-09", "2027-03-10")).toBe(3);
    expect(neededPerWeek(16, 15, "2027-03-01", "2027-03-10")).toBe(0);
  });
});

describe("shownEvents", () => {
  const lead = (n: number, cityId: LiveEvent["cityId"]): LiveEvent => ({
    ...base,
    ...facts,
    id: `lead-${n}`,
    cityId,
    type: "lead",
    district: null,
    source,
    noPhoneYet: false,
  });
  const complaint: LiveEvent = {
    ...base,
    ...facts,
    id: "old",
    date: "2027-02-01",
    cityId: "blumenau",
    type: "complaint",
    caseId: "old",
    description: "x",
    dueAt: "2027-02-02T12:00:00Z",
    overdue: true,
  };

  it("keeps an old open complaint whatever happened after it", () => {
    const fresh = Array.from({ length: 25 }, (_, i) => lead(i, "blumenau"));
    const shown = shownEvents([...fresh, complaint], "all");
    expect(shown.events).toHaveLength(FEED_MAX + 1);
    expect(shown.events.at(-1)).toEqual(complaint);
    expect(shown.events[0]).toEqual(fresh[0]);
    expect(shown.more).toBe(true);
  });

  it("cuts after the city is chosen, so another city's events never push its own out", () => {
    const other = Array.from({ length: 25 }, (_, i) => lead(i, "balneario-camboriu"));
    const own = lead(99, "blumenau");
    const everywhere = lead(100, null);
    expect(shownEvents([...other, own, everywhere], "blumenau")).toEqual({
      events: [own, everywhere],
      more: false,
    });
  });
});
