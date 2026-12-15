import { describe, expect, it } from "vitest";
import { scheduledJobs } from "@/demo/jobs";
import { leadingIndicators } from "@/demo/metrics";
import { orders } from "@/demo/orders";
import {
  accessPending,
  applyMoves,
  canChange,
  freeSlots,
  freeSlotsOn,
  minutesBetweenTimes,
  orderHref,
  slotOf,
  weekDays,
  weekLoad,
} from "./logic";

describe("jobs schedule logic", () => {
  it("puts start times into morning, afternoon and evening slots", () => {
    expect(slotOf("08:30")).toBe("morning");
    expect(slotOf("11:59")).toBe("morning");
    expect(slotOf("12:00")).toBe("afternoon");
    expect(slotOf("15:00")).toBe("afternoon");
    expect(slotOf("16:30")).toBe("evening");
  });

  it("lists the working week Mon 07/12 – Sat 12/12", () => {
    expect(weekDays()).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
    ]);
  });

  it("books 13 of 18 slots, the same load as Metrics", () => {
    const load = weekLoad(scheduledJobs, 1);
    expect(load).toEqual({ booked: 13, total: 18, percent: 72 });
    const metrics = leadingIndicators.find((l) => l.id === "installerLoad")?.values;
    expect(metrics).toEqual({ done: load.booked, total: load.total, percent: load.percent });
  });

  it("never double-books an installer's slot", () => {
    const keys = scheduledJobs.map((j) => `${j.installerId}|${j.date}|${slotOf(j.time)}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("finds the free slots from a date on", () => {
    expect(freeSlots(scheduledJobs, "installer-1", "2026-12-07")).toHaveLength(5);
    expect(freeSlots(scheduledJobs, "installer-1", "2026-12-08")[0]).toEqual({
      date: "2026-12-08",
      slot: "evening",
      time: "16:30",
    });
    expect(freeSlotsOn(scheduledJobs, "installer-1", "2026-12-07")).toBe(0);
    expect(freeSlotsOn(scheduledJobs, "installer-1", "2026-12-10")).toBe(1);
  });

  it("applies a move and keeps the list in date order", () => {
    const moved = applyMoves(scheduledJobs, {
      "j-0132": { date: "2026-12-12", time: "16:30", installerId: "installer-1" },
    });
    expect(moved.at(-1)?.id).toBe("j-0132");
    expect(freeSlots(moved, "installer-1", "2026-12-08")).not.toContainEqual(
      expect.objectContaining({ date: "2026-12-12", slot: "evening" }),
    );
    expect(weekLoad(moved, 1).booked).toBe(13);
  });

  it("only lets a job that has not started be moved", () => {
    const byId = (id: string) => scheduledJobs.find((j) => j.id === id)!;
    expect(canChange(byId("j-0147"))).toBe(false);
    expect(canChange(byId("j-0149"))).toBe(false);
    expect(canChange(byId("j-0132"))).toBe(true);
  });

  it("measures the job time 09:02 → 11:12 as 2 h 10 min", () => {
    expect(minutesBetweenTimes("09:02", "11:12")).toBe(130);
    expect(minutesBetweenTimes("11:12", "09:02")).toBe(0);
  });

  it("flags upcoming jobs without building access", () => {
    expect(accessPending(scheduledJobs).map((j) => j.orderNumber)).toEqual(["#0134", "#0146", "#0140"]);
  });
});

describe("orderHref", () => {
  const boardNumbers = orders.map((o) => o.number);
  it("links a job to its order in the pipeline", () => {
    expect(orderHref("#0145", boardNumbers)).toBe("/orders?order=0145");
  });
  it("gives no link for an order outside the demo pipeline", () => {
    expect(orderHref("#0147", boardNumbers)).toBeNull();
  });
  it("finds a pipeline order for some scheduled job", () => {
    expect(scheduledJobs.some((j) => orderHref(j.orderNumber, boardNumbers) !== null)).toBe(true);
  });
});
