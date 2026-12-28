import { describe, expect, it } from "vitest";
import { orders } from "@/demo/orders";
import { clientDataFile, clientDataFileName } from "@/server/exports/client-data";
import { ledgerEntries, payouts } from "@/demo/finance";
import { objectives } from "@/demo/goals";
import { weekTasks } from "@/demo/goals-week";
import { partners } from "@/demo/partners";
import { teamMembers } from "@/demo/team";
import { channelOf, ledgerMethod, serviceOf } from "./db/finance";
import { bothLanguages, initialsOf, krScreenValue, weekOf } from "./db/goals";
import { monthBounds } from "./db/team";
import { jobStatus } from "./db/jobs";
import { logEntriesOf } from "./db/mailing";
import { funnelOf } from "./db/metrics";
import { mailingLog, mailingTemplates } from "@/demo/mailing";
import { funnel7d as demoFunnel } from "@/demo/company";
import { socialPosts } from "@/demo/social";
import { campaigns } from "@/demo/marketing";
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

  it("serve the Goals, Team and Partners demo sets", async () => {
    const goals = await demoRepositories.goals.load();
    expect(goals.objectives).toBe(objectives);
    expect(goals.weekTasks).toBe(weekTasks);
    expect(goals.week).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(goals.planner?.drafts.length).toBeGreaterThan(0);
    const team = await demoRepositories.team.load();
    expect(team.members).toBe(teamMembers);
    const partnersData = await demoRepositories.partners.load();
    expect(partnersData.partners).toBe(partners);
    expect(partnersData.partnersTarget).toBe(5);
  });

  it("serve the Mailing, Metrics, Marketing, Social and Reports demo sets", async () => {
    const mailing = await demoRepositories.mailing.load();
    expect(mailing.templates).toBe(mailingTemplates);
    expect(mailing.log).toBe(mailingLog);
    expect(mailing.orders).toBe(orders);
    const metrics = await demoRepositories.metrics.load();
    expect(metrics.funnel).toBe(demoFunnel);
    const marketing = await demoRepositories.marketing.load();
    expect(marketing.campaigns.map((c) => c.code)).toEqual(campaigns.map((c) => c.code));
    expect(marketing.onServer).toBe(false);
    const social = await demoRepositories.social.load();
    expect(social.posts).toBe(socialPosts);
    const calendar = await demoRepositories.reports.calendar();
    expect(calendar.adWeekOnly).toBe(true);
    const reports = await demoRepositories.reports.load({ type: "pnl", range: calendar.periods.week });
    expect(reports.ledger).toBe(ledgerEntries);
    expect(reports.campaigns.length).toBeGreaterThan(0);
    const codes = campaigns.map((c) => c.code);
    expect(reports.campaigns.every((c) => codes.includes(c.code))).toBe(true);
    // The demo keeps Settings → Компания on the device.
    expect(await demoRepositories.settings.company()).toBeNull();
    expect(await demoRepositories.settings.priceList()).toBeNull();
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

  it("shows Goals texts in both languages and KR values in the screen's unit", () => {
    expect(bothLanguages("Отзывы", null)).toEqual({ ru: "Отзывы", "pt-BR": "Отзывы" });
    expect(bothLanguages("  ", "Avaliações")).toEqual({ ru: "Avaliações", "pt-BR": "Avaliações" });
    expect(bothLanguages("Отзывы", "Avaliações")).toEqual({ ru: "Отзывы", "pt-BR": "Avaliações" });
    expect(krScreenValue("percent", 3_100)).toBe(31);
    expect(krScreenValue("moneyCents", 81_200)).toBe(81_200);
    expect(initialsOf("Iurii")).toBe("IU");
    expect(initialsOf("Ana  Souza")).toBe("AS");
  });

  it("finds the planning week and the São Paulo month", () => {
    expect(weekOf("2026-12-07")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(weekOf("2026-12-13")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(weekOf("2026-12-31")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
    // 31/12 22:00 in São Paulo is already 1 January in UTC.
    const { from, to } = monthBounds(new Date("2027-01-01T01:00:00Z"));
    expect(from.toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(to.toISOString()).toBe("2027-01-01T03:00:00.000Z");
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

describe("mailing and metrics mapping", () => {
  it("logs a prepared chat once opened and once marked as sent", () => {
    const base = { id: "q1", clientId: "c1", code: "REVISAO", campaign: "REVISAO" };
    expect(logEntriesOf({ ...base, openedAt: null, sentMarkedAt: null })).toEqual([]);
    const entries = logEntriesOf({
      ...base,
      openedAt: new Date("2026-12-04T13:02:00Z"),
      sentMarkedAt: new Date("2026-12-04T13:03:00Z"),
    });
    expect(entries.map((e) => [e.status, e.at, e.templateCode])).toEqual([
      ["opened", "2026-12-04T10:02:00-03:00", "REVISAO"],
      ["sent_marked", "2026-12-04T10:03:00-03:00", "REVISAO"],
    ]);
    expect(new Set(entries.map((e) => e.id)).size).toBe(2);
    expect(
      logEntriesOf({ ...base, code: null, openedAt: new Date(0), sentMarkedAt: null })[0].templateCode,
    ).toBe("REVISAO");
  });

  it("counts the funnel steps and leaves out repeat orders and referrals", () => {
    expect(
      funnelOf([
        { stage: "dialog_started", n: 12 },
        { stage: "lead_qualified", n: 7 },
        { stage: "quote_sent", n: 5 },
        { stage: "quote_accepted", n: 3 },
        { stage: "paid", n: 2 },
        { stage: "review_5star", n: 1 },
        { stage: "repeat_order", n: 4 },
        { stage: "referral_lead", n: 9 },
      ]),
    ).toEqual({ dialogs: 12, leads: 7, quotes: 5, agreed: 3, paid: 2, reviews: 1 });
    expect(funnelOf([])).toEqual({ dialogs: 0, leads: 0, quotes: 0, agreed: 0, paid: 0, reviews: 0 });
  });
});
