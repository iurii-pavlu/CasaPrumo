import { describe, expect, it } from "vitest";
import { company } from "@/demo/company";
import type { ScheduledJob } from "@/demo/jobs";
import { demoRepositories as repos } from "@/server/repositories/demo";
import { homeSummary, MAX_BEHIND, type HomeSources } from "./summary";

const owner = async (): Promise<HomeSources> => ({
  today: company.today,
  now: company.now,
  personId: "owner",
  orders: { data: await repos.orders.load(), kpi: await repos.orders.kpi() },
  jobs: await repos.jobs.load(),
  finance: await repos.finance.load(),
  goals: await repos.goals.load(),
});

const manager = async (): Promise<HomeSources> => ({ ...(await owner()), finance: null, personId: "" });

const alertsOf = (s: HomeSources) =>
  homeSummary(s).alerts.map((a) => [a.kind, a.tone, a.count, a.cents ?? null]);

describe("Home summary", () => {
  it("lists what needs the owner, the urgent first, with the money behind it", async () => {
    expect(alertsOf(await owner())).toEqual([
      ["casesOverdue", "red", 1, null],
      ["unmatchedPix", "red", 2, 82_600],
      ["unpaid", "amber", 1, 84_000],
      ["followUps", "amber", 1, null],
      ["newLeads", "amber", 3, null],
    ]);
  });

  it("shows the figures of the sections", async () => {
    const s = homeSummary(await owner());
    expect(s.money).toMatchObject({
      cashCents: company.cashCents,
      changeTodayCents: company.cashChangeTodayCents,
      incomeCents: 493_000,
      profitCents: 318_000,
      openingStored: true,
    });
    expect(s.sales).toMatchObject({
      leads: { count: 14, change: 3 },
      quotes: { count: 2, cents: 214_000 },
      conversion: { agreed: 5, leads: 14, targetPercent: 25 },
      paidOrders: { count: 7, target: 25 },
      averageTicket: { cents: 81_200, targetCents: 75_000 },
    });
    expect(s.jobs!.today.map((j) => j.time)).toEqual(["09:00", "14:00", "16:30"]);
    expect(s.jobs!.tomorrow).toBe(2);
    expect(s.tasks).toMatchObject({ openCount: 2, total: 3 });
  });

  it("gives a manager no money at all", async () => {
    const s = homeSummary(await manager());
    expect(s.money).toBeNull();
    expect(s.alerts.map((a) => a.kind)).toEqual(["casesOverdue", "unpaid", "followUps", "newLeads"]);
    expect(s.alerts.filter((a) => a.cents !== undefined)).toEqual([]);
  });

  it("leaves out every block and alert of a section that is closed", async () => {
    const s = homeSummary({ ...(await owner()), orders: null, jobs: null, goals: null });
    expect(s.jobs).toBeNull();
    expect(s.sales).toBeNull();
    expect(s.sprint).toBeNull();
    expect(s.tasks).toBeNull();
    expect(s.alerts.map((a) => a.kind)).toEqual(["unmatchedPix"]);
    expect(homeSummary({ ...(await manager()), orders: null, jobs: null, goals: null }).alerts).toEqual([]);
  });

  it("takes what an order still owes from the orders, part payments counted", async () => {
    const base = await owner();
    const payment = (stage: "due" | "advance" | "late", dueCents: number) => ({
      orderId: stage,
      stage,
      finalCents: 100_000,
      confirmedCents: 100_000 - dueCents,
      dueCents,
    });
    const data = {
      ...base.orders!.data,
      onServer: true,
      payments: {
        "#0148": payment("due", 30_000),
        "#0200": payment("due", 5_000),
        // An advance is not owed yet; an order marked paid by hand is settled for the owner.
        "#0201": payment("advance", 90_000),
        "#0202": payment("late", 10_000),
      },
    };
    const unpaid = homeSummary({ ...base, orders: { ...base.orders!, data } }).alerts.find(
      (a) => a.kind === "unpaid",
    );
    expect(unpaid).toMatchObject({ count: 2, cents: 35_000 });
  });

  it("turns an unpaid job red the day after, and ignores a job whose order is closed", async () => {
    const base = await owner();
    const waiting = base.jobs!.jobs.find((j) => j.status === "awaiting_pix")!;
    const withJobs = (jobs: ScheduledJob[]) =>
      homeSummary({ ...base, jobs: { ...base.jobs!, jobs } }).alerts.find((a) => a.kind === "unpaid");
    expect(withJobs([{ ...waiting, date: "2026-12-06" }])).toMatchObject({ tone: "red", count: 1 });
    const lost = base.orders!.data.orders.find((o) => o.status === "lost")!;
    expect(withJobs([{ ...waiting, orderNumber: lost.number }])).toBeUndefined();
    // Two visits of one order are one unpaid order.
    expect(withJobs([waiting, { ...waiting, id: "second" }])).toMatchObject({ count: 1 });
  });

  it("warns of building access for today and tomorrow only", async () => {
    const base = await owner();
    const job = { ...base.jobs!.jobs[0], status: "scheduled", accessStatus: "pending" } as const;
    const jobs = ["2026-12-07", "2026-12-08", "2026-12-09"].map((date) => ({ ...job, id: date, date }));
    const access = homeSummary({ ...base, jobs: { ...base.jobs!, jobs } }).alerts.find(
      (a) => a.kind === "accessPending",
    );
    expect(access).toMatchObject({ count: 2, tone: "amber" });
  });

  it("brings a payout up three days before its date and turns it red after", async () => {
    const base = await owner();
    const payoutOn = (today: string) =>
      homeSummary({ ...base, today }).alerts.find((a) => a.kind === "payoutsDue");
    expect(payoutOn("2027-01-01")).toBeUndefined();
    expect(payoutOn("2027-01-02")).toMatchObject({ tone: "amber", count: 1, cents: 242_000 });
    expect(payoutOn("2027-01-05")).toMatchObject({ tone: "amber" });
    expect(payoutOn("2027-01-06")).toMatchObject({ tone: "red" });
  });

  it("names the key results furthest behind an even pace; no sprint, no block", async () => {
    const base = await owner();
    const sprintOn = (day: number, length = 60) => {
      const goals = base.goals!;
      const overview = { ...goals.overview, sprint: { ...goals.overview.sprint, day, length } };
      return homeSummary({ ...base, goals: { ...goals, overview } }).sprint;
    };
    expect(sprintOn(12)).toMatchObject({ score: 0.53, keyResults: 7, behindCount: 0, behind: [] });
    expect(sprintOn(1)!.pace).toBe(0);
    const late = sprintOn(60)!;
    expect(late.behindCount).toBeGreaterThan(0);
    expect(late.behind.length).toBeLessThanOrEqual(MAX_BEHIND);
    expect(late.behind.map((k) => k.score)).toEqual(
      late.behind.map((k) => k.score).toSorted((a, b) => a - b),
    );
    expect(sprintOn(0, 0)).toBeNull();
  });
});
