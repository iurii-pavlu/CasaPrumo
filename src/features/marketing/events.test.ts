import { describe, expect, it } from "vitest";
import { eventHref, neededPerWeek, type LiveEvent } from "./events";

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
