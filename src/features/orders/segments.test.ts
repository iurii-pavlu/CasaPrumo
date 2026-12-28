import { describe, expect, it } from "vitest";
import { clientRecords, hasMarketingConsent, orderServices } from "@/demo/clients";
import { clients, orders } from "@/demo/orders";
import {
  activeFilterCount,
  buildClientRows,
  clientExport,
  drawerOrderFor,
  emptySegment,
  lastOrderMonths,
  mailingRecipients,
  matchesSegment,
  segmentFromParams,
  segmentSummary,
  segmentToParams,
  type SegmentFilters,
} from "./segments";

const rows = buildClientRows(clients, orders, { records: clientRecords, orderServices });
const segment = (f: Partial<SegmentFilters>) =>
  rows.filter((r) => matchesSegment(r, { ...emptySegment, ...f }));
const names = (list: typeof rows) => list.map((r) => r.client.firstName).sort();

describe("client rows", () => {
  it("has one row per client with orders, LTV and the last paid date", () => {
    expect(rows).toHaveLength(17);
    const rafael = rows.find((r) => r.client.id === "c-rafael")!;
    expect(rafael).toMatchObject({ orderCount: 1, ltvCents: 118_000, lastPaidAt: "2026-11-27" });
    const ana = rows.find((r) => r.client.id === "c-ana")!;
    expect(ana).toMatchObject({ ltvCents: 0, lastPaidAt: null, consentSince: "2026-12-02" });
    expect(ana.services).toEqual(["curtains", "tv"]);
  });

  it("counts 11 consented clients and 6 without consent", () => {
    expect(segmentSummary(rows)).toEqual({ total: 17, recipients: 11, withoutConsent: 6 });
  });

  it("lets a session consent override the seed (new-lead form)", () => {
    const withOverride = buildClientRows(clients, orders, {
      records: clientRecords,
      orderServices,
      consentOverrides: { "c-patricia": "2026-12-07" },
    });
    expect(withOverride.find((r) => r.client.id === "c-patricia")?.consentSince).toBe("2026-12-07");
  });
});

describe("segments builder", () => {
  it("December birthdays: 6 clients, mailing counts only the 5 consented", () => {
    const dec = segment({ birthMonth: 12 });
    expect(names(dec)).toEqual(["Ana Ribeiro", "Fernanda", "Gustavo", "Helena", "Larissa", "Patrícia"]);
    expect(segmentSummary(dec)).toEqual({ total: 6, recipients: 5, withoutConsent: 1 });
    expect(names(mailingRecipients(dec))).not.toContain("Patrícia");
  });

  it("filters by city, service, spend, last order, tags and consent", () => {
    expect(names(segment({ city: "blumenau", service: "tv" }))).toEqual(["Fernanda", "Gustavo"]);
    expect(names(segment({ spend: "gte1000" }))).toEqual(["Rafael"]);
    expect(segment({ spend: "none" })).toHaveLength(10);
    expect(names(segment({ lastOrder: "2026-11" }))).toEqual(["Gustavo", "Mariana", "Rafael"]);
    expect(segment({ lastOrder: "none" })).toHaveLength(10);
    expect(names(segment({ tags: ["review5", "referrer"] }))).toEqual(["Fernanda"]);
    expect(segmentSummary(segment({ consent: "no" }))).toEqual({
      total: 6,
      recipients: 0,
      withoutConsent: 6,
    });
  });

  it("lists last-order months newest first and counts active filters", () => {
    expect(lastOrderMonths(rows)).toEqual(["2026-12", "2026-11"]);
    expect(activeFilterCount(emptySegment)).toBe(0);
    expect(activeFilterCount({ ...emptySegment, birthMonth: 12, tags: ["review5", "referrer"] })).toBe(3);
  });

  it("hands the segment to Mailing with consent forced to yes, and reads it back", () => {
    const f: SegmentFilters = {
      ...emptySegment,
      city: "blumenau",
      birthMonth: 12,
      tags: ["review5"],
      consent: "no",
    };
    const params = segmentToParams(f);
    expect(params.get("consent")).toBe("yes");
    expect(segmentFromParams(params)).toEqual({ ...f, consent: "yes" });
    expect(segmentFromParams(new URLSearchParams("birthMonth=13&spend=x&tags=vip,review5"))).toEqual({
      ...emptySegment,
      tags: ["review5"],
    });
  });
});

describe("drawer and LGPD export", () => {
  it("opens the client's open order, else the latest", () => {
    expect(drawerOrderFor("c-ana", orders)?.number).toBe("#0142");
    expect(drawerOrderFor("c-rafael", orders)?.number).toBe("#0125");
  });

  it("exports the client's data with consent and orders", () => {
    const row = rows.find((r) => r.client.id === "c-fernanda")!;
    const data = JSON.parse(
      clientExport(row, orders, {
        exportedAt: "2026-12-07",
        photoConsents: {
          "#0131": { answer: "anonymous", via: "on_site", answeredOn: "2026-12-05", recordedBy: "Mestre" },
        },
      }),
    );
    expect(data.client.name).toBe("Fernanda");
    expect(data.marketingConsent).toEqual({ given: true, since: "2026-12-05" });
    expect(data.orders).toEqual([
      {
        number: "#0131",
        status: "paid",
        job: "TV e prateleira",
        amountCents: 69_000,
        paidAt: "2026-12-05",
        photoConsent: { given: true, answeredOn: "2026-12-05", via: "on_site" },
      },
    ]);
  });

  it("exports the address with the building's access and the point on the map (MAP-1)", () => {
    const row = rows.find((r) => r.client.id === "c-fernanda")!;
    const point = { lat: -26.9189, lng: -49.0661 };
    const exported = (extra: object) =>
      JSON.parse(clientExport(row, orders, { exportedAt: "2026-12-07", ...extra })).client;
    expect(
      exported({ address: "Rua XV de Novembro, 100", place: { accessStatus: "house", point } }),
    ).toMatchObject({ address: "Rua XV de Novembro, 100", buildingAccess: "house", mapPoint: point });
    expect(exported({})).toMatchObject({ address: null, buildingAccess: null, mapPoint: null });
  });

  it("exports an order whose client was not asked about the photos as no consent", () => {
    const row = rows.find((r) => r.client.id === "c-fernanda")!;
    const data = JSON.parse(clientExport(row, orders, { exportedAt: "2026-12-07" }));
    expect(data.orders[0].photoConsent).toEqual({ given: false, answeredOn: null, via: null });
  });
});

describe("seed", () => {
  it("has a record and services for every client and order", () => {
    for (const c of clients) expect(clientRecords[c.id], c.id).toBeDefined();
    for (const o of orders) expect(orderServices[o.number], o.number).toBeDefined();
  });

  it("knows consent from the form flag or the seed record", () => {
    expect(hasMarketingConsent({ id: "c-ana" })).toBe(true);
    expect(hasMarketingConsent({ id: "c-patricia" })).toBe(false);
    expect(hasMarketingConsent({ id: "c-new", marketingConsent: true })).toBe(true);
  });
});
