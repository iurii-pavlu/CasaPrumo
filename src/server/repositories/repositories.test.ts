import { describe, expect, it } from "vitest";
import { orders } from "@/demo/orders";
import { clientDataFile, clientDataFileName } from "@/server/exports/client-data";
import { ledgerEntries, payouts } from "@/demo/finance";
import { channelOf, ledgerMethod, serviceOf } from "./db/finance";
import { jobStatus } from "./db/jobs";
import { boardStatus, serviceKindOf } from "./db/orders";
import { modifiersOf } from "./db/quotes";
import { displayPhone, localDate, localInstant, localTime, orderNumber, sourceLabel } from "./db/shared";
import { demoQuoteSource, demoRepositories } from "./demo";
import { dataSource } from "./index";

describe("data source", () => {
  it("reads the database only when CP_DATA_SOURCE=db", () => {
    expect(dataSource({})).toBe("demo");
    expect(dataSource({ CP_DATA_SOURCE: "demo" })).toBe("demo");
    expect(dataSource({ CP_DATA_SOURCE: " DB " })).toBe("db");
    expect(dataSource({ CP_DATA_SOURCE: "postgres" })).toBe("demo");
  });
});

describe("demo repositories", () => {
  it("serve the Phase A demo set", async () => {
    const data = await demoRepositories.orders.load();
    expect(data.orders).toBe(orders);
    expect(data.defaultOrderNumber).toBe("#0142");
    const jobs = await demoRepositories.jobs.load();
    expect(jobs.orderNumbers).toContain("#0145");
    expect(jobs.orderNumbers).not.toContain("#0147");
  });

  it("serve the Finance demo set", async () => {
    const data = await demoRepositories.finance.load();
    expect(data.ledger).toBe(ledgerEntries);
    expect(data.payouts).toBe(payouts);
    expect(data.orders).toBe(orders);
    expect(data.accountantPackages.map((p) => p.month)).toEqual(["2026-11", "2026-12"]);
  });

  it("open a quote by its route id", async () => {
    expect(await demoRepositories.quotes.ids()).toContain("0151");
    expect(demoQuoteSource("0151")?.saved?.items).toHaveLength(2);
    expect(demoQuoteSource("0152")?.saved).toBeNull();
    expect(await demoRepositories.quotes.load("9999")).toBeNull();
  });
});

describe("database row mapping", () => {
  it("shows São Paulo dates and times", () => {
    const instant = new Date("2026-12-08T02:30:00Z");
    expect(localDate(instant)).toBe("2026-12-07");
    expect(localTime(instant)).toBe("23:30");
    expect(localInstant(instant)).toBe("2026-12-07T23:30:00-03:00");
  });

  it("masks phones and pads order numbers", () => {
    expect(displayPhone("+5547999124410")).toBe("+55 47 9····-4410");
    expect(displayPhone("123")).toBe("····");
    expect(orderNumber(142)).toBe("#0142");
  });

  it("names the source with its campaign", () => {
    expect(sourceLabel("ig_ads", "IG03").ru).toMatch(/ · IG03$/);
  });

  it("keeps jobs that wait for the Pix under «Монтаж в графике»", () => {
    expect(boardStatus("awaiting_payment")).toBe("job_scheduled");
    expect(boardStatus("partially_paid")).toBe("job_scheduled");
    expect(boardStatus("quote_sent")).toBe("quote_sent");
  });

  it("finds the service kind of a price-list code", () => {
    expect(serviceKindOf("tv-wall-55")).toEqual(["tv"]);
    expect(serviceKindOf("combo-curtain-tv")).toEqual(["curtains", "tv"]);
    expect(serviceKindOf("roller-blind")).toEqual(["blinds"]);
    expect(serviceKindOf("visit")).toEqual([]);
  });

  it("reads stored quote modifiers defensively", () => {
    expect(modifiersOf({ highCeiling: true, porcelainPoints: 2, urgent: "yes" })).toEqual({
      highCeiling: true,
      porcelainPoints: 2,
      urgent: false,
    });
    expect(modifiersOf(null)).toEqual({ highCeiling: false, porcelainPoints: 0, urgent: false });
  });

  it("maps ledger methods, channels and service lines", () => {
    expect(ledgerMethod("transfer")).toBe("transfer");
    expect(ledgerMethod(null)).toBe("boleto");
    expect(channelOf("ig_ads")).toBe("meta");
    expect(channelOf("partner")).toBe("partnersB2b");
    expect(channelOf("site")).toBeUndefined();
    expect(channelOf(null)).toBeUndefined();
    expect(serviceOf("measurementVisit", ["curtains"])).toBe("measurementVisit");
    expect(serviceOf("services", ["tv", "curtains"])).toBe("tvMount");
    expect(serviceOf("services", undefined)).toBeUndefined();
  });

  it("derives the job state from its times and the order", () => {
    const none = { startedAt: null, finishedAt: null };
    const started = { startedAt: new Date(), finishedAt: null };
    const finished = { startedAt: new Date(), finishedAt: new Date() };
    expect(jobStatus(none, "job_scheduled")).toBe("scheduled");
    expect(jobStatus(started, "job_scheduled")).toBe("in_progress");
    expect(jobStatus(finished, "awaiting_payment")).toBe("awaiting_pix");
    expect(jobStatus(finished, "paid")).toBe("paid");
  });
});

describe("client data export", () => {
  it("builds the LGPD file of a client from the Orders data", async () => {
    const data = await demoRepositories.orders.load();
    expect(clientDataFileName("c-fernanda", "2026-12-07")).toBe("casa-prumo-client-fernanda-2026-12-07.json");
    const file = clientDataFile(data, "c-fernanda", "2026-12-07")!;
    const json = JSON.parse(file.content);
    expect(json.client.name).toBe("Fernanda");
    expect(json.exportedAt).toBe("2026-12-07");
    expect(file.rowCount).toBe(1 + json.orders.length);
    expect(clientDataFile(data, "c-nobody", "2026-12-07")).toBeNull();
  });
});
