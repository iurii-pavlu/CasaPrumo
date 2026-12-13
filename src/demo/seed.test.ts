import { describe, expect, it } from "vitest";
import { cities, company, financeWeek, funnel7d, people, sprintProfitCents } from "./company";
import { objectives } from "./goals";
import { installerAgenda, installerJobsToday, installerProfile } from "./installer";
import { scheduledJobs } from "./jobs";
import { clients, orders } from "./orders";
import {
  averageOkrScore,
  averageTicketCents,
  paidOrdersInSprint,
  pipelineCounts,
  weekProfitCents,
} from "./selectors";

describe("demo seed agrees across screens (docs/03_screens.md §9)", () => {
  it("anchors the prototype at Mon 07/12/2026 17:42, sprint day 12 of 60", () => {
    expect(company.now).toBe("2026-12-07T17:42:00-03:00");
    expect(company.sprint).toMatchObject({ day: 12, length: 60, startDate: "2026-11-26" });
  });

  it("shows cash R$ 8.430 with +R$ 980 today", () => {
    expect(company.cashCents).toBe(843_000);
    expect(company.cashChangeTodayCents).toBe(98_000);
  });

  it("has 7 paid orders in the sprint with an average ticket of R$ 812", () => {
    expect(paidOrdersInSprint()).toHaveLength(7);
    expect(averageTicketCents()).toBe(81_200);
    const kr = objectives[0].keyResults;
    expect(kr[0].current).toBe(paidOrdersInSprint().length);
    expect(kr[1].current).toBe(averageTicketCents());
  });

  it("matches the Orders pipeline columns 3 · 2 · 1 · 2 · 7 · 2", () => {
    expect(pipelineCounts()).toEqual({
      new_lead: 3,
      quote_sent: 2,
      visit_scheduled: 1,
      job_scheduled: 2,
      paid: 7,
      lost: 2,
    });
  });

  it("has the 7-day funnel 31 → 14 → 11 → 5 → 4 → 3", () => {
    expect(funnel7d).toEqual({ dialogs: 31, leads: 14, quotes: 11, agreed: 5, paid: 4, reviews: 3 });
  });

  it("has week revenue R$ 4.870, costs R$ 1.750, profit R$ 3.120 and sprint profit R$ 5.640", () => {
    expect(financeWeek.revenueCents).toBe(487_000);
    expect(financeWeek.costsCents).toBe(175_000);
    expect(weekProfitCents()).toBe(312_000);
    expect(sprintProfitCents).toBe(564_000);
  });

  it("averages the OKR score to 0,53", () => {
    expect(averageOkrScore()).toBe(0.53);
  });

  it("gives the installer 3 jobs today in BC and 11 / 30 this month", () => {
    expect(installerJobsToday).toHaveLength(3);
    expect(installerJobsToday.every((j) => j.cityId === "balneario-camboriu")).toBe(true);
    expect(installerProfile.monthlyTarget).toEqual({ done: 11, target: 30 });
    expect(installerProfile.payout.accruedCents).toBe(242_000);
    expect(installerProfile.payout.nextPayoutDate).toBe("2027-01-05");
  });

  it("keeps the jobs schedule in step with the installer app, Orders and the cash", () => {
    const today = scheduledJobs.filter((j) => j.date === company.today);
    expect(today.map((j) => [j.orderNumber, j.time, j.clientFirstName, j.amountCents])).toEqual(
      installerJobsToday.map((j) => [j.orderNumber, j.scheduledTime, j.clientFirstName, j.amountCents]),
    );
    const paidToday = today.filter((j) => j.status === "paid").reduce((s, j) => s + j.amountCents, 0);
    expect(paidToday).toBe(company.cashChangeTodayCents);
    expect(installerAgenda.filter((a) => a.date === "2026-12-08")).toHaveLength(2);
    expect(installerAgenda.every((a) => a.date > company.today)).toBe(true);
    for (const o of orders.filter((o) => o.status === "job_scheduled")) {
      const job = scheduledJobs.find((j) => j.orderNumber === o.number);
      const client = clients.find((c) => c.id === o.clientId);
      expect(job, o.number).toBeDefined();
      expect(job?.clientFirstName).toBe(client?.firstName);
      expect(job?.amountCents).toBe(o.amountCents);
      expect(job?.cityId).toBe(o.cityId);
    }
    const jobOrders = new Set(scheduledJobs.map((j) => j.orderNumber));
    expect(jobOrders.size).toBe(scheduledJobs.length);
    for (const o of orders.filter((o) => o.status !== "job_scheduled"))
      expect(jobOrders.has(o.number), o.number).toBe(false);
    for (const j of scheduledJobs) expect(people.some((p) => p.id === j.installerId)).toBe(true);
  });

  it("keeps referential integrity", () => {
    const clientIds = new Set(clients.map((c) => c.id));
    for (const o of orders) expect(clientIds.has(o.clientId), o.number).toBe(true);
    expect(new Set(orders.map((o) => o.number)).size).toBe(orders.length);
    expect(people.some((p) => p.id === installerProfile.personId)).toBe(true);
    expect(cities.filter((c) => c.status === "active").map((c) => c.code)).toEqual(["BLU", "BC"]);
  });

  it("contains no unmasked phone numbers", () => {
    for (const c of clients) expect(c.phoneMasked).toMatch(/····/);
  });
});
