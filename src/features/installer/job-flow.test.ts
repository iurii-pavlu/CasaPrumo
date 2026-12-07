import { describe, expect, it } from "vitest";
import {
  MIN_PHOTOS_AFTER,
  canFinish,
  createWorkday,
  missingChecklist,
  workdayReducer,
  type Workday,
} from "./job-flow";
import type { ChecklistItemId } from "@/demo/types";

const ALL: ChecklistItemId[] = ["vacuum", "floorProtection", "photos"];
const jobs = (...ids: string[]) => ids.map((id) => ({ id, checklist: ALL }));

const T0 = "2026-12-07T12:02:00.000Z";
const T1 = "2026-12-07T14:12:00.000Z";

function run(state: Workday, ...actions: Parameters<typeof workdayReducer>[1][]): Workday {
  return actions.reduce(workdayReducer, state);
}

describe("installer workday flow", () => {
  it("refuses to finish while the checklist is incomplete", () => {
    const day = run(
      createWorkday(jobs("a"), 0, ["vacuum"]),
      { type: "start", at: T0 },
      { type: "addPhoto" },
      { type: "addPhoto" },
      { type: "finish", at: T1 },
    );
    expect(day.jobs.a.status).toBe("running");
  });

  it("starts on the first job, all jobs ready", () => {
    const day = createWorkday(jobs("a", "b"), 11, ALL);
    expect(day.currentId).toBe("a");
    expect(day.jobs.a.status).toBe("ready");
  });

  it("records the start time", () => {
    const day = run(createWorkday(jobs("a"), 0, ALL), { type: "start", at: T0 });
    expect(day.jobs.a).toMatchObject({ status: "running", startedAt: T0 });
  });

  it(`refuses to finish with fewer than ${MIN_PHOTOS_AFTER} photos after`, () => {
    let day = run(createWorkday(jobs("a"), 0, ALL), { type: "start", at: T0 }, { type: "addPhoto" });
    expect(canFinish(day.jobs.a)).toBe(false);
    day = workdayReducer(day, { type: "finish", at: T1 });
    expect(day.jobs.a.status).toBe("running");
  });

  it("goes start → photos → finish → paid and counts the job toward the target", () => {
    const day = run(
      createWorkday(jobs("a", "b"), 11, ALL),
      { type: "start", at: T0 },
      { type: "addPhoto" },
      { type: "addPhoto" },
      { type: "finish", at: T1 },
    );
    expect(day.jobs.a.status).toBe("awaitingPayment");
    expect(day.doneThisMonth).toBe(11);

    const paid = workdayReducer(day, { type: "paymentReceived", at: T1 });
    expect(paid.jobs.a.status).toBe("paid");
    expect(paid.doneThisMonth).toBe(12);
  });

  it("ignores a duplicate payment (idempotent, like the Inter webhook)", () => {
    const day = run(
      createWorkday(jobs("a"), 0, ALL),
      { type: "start", at: T0 },
      { type: "addPhoto" },
      { type: "addPhoto" },
      { type: "finish", at: T1 },
      { type: "paymentReceived", at: T1 },
      { type: "paymentReceived", at: T1 },
    );
    expect(day.doneThisMonth).toBe(1);
  });

  it("moves to the next unpaid job only after payment", () => {
    let day = createWorkday(jobs("a", "b"), 0, ALL);
    day = workdayReducer(day, { type: "next" });
    expect(day.currentId).toBe("a");
    day = run(
      day,
      { type: "start", at: T0 },
      { type: "addPhoto" },
      { type: "addPhoto" },
      { type: "finish", at: T1 },
      { type: "paymentReceived", at: T1 },
      { type: "next" },
    );
    expect(day.currentId).toBe("b");
  });

  it("ends the day with no current job when all are paid", () => {
    const day = run(
      createWorkday(jobs("a"), 0, ALL),
      { type: "start", at: T0 },
      { type: "addPhoto" },
      { type: "addPhoto" },
      { type: "finish", at: T1 },
      { type: "paymentReceived", at: T1 },
      { type: "next" },
    );
    expect(day.currentId).toBeNull();
  });

  it("toggles checklist items", () => {
    let day = createWorkday(jobs("a"), 0, ["vacuum"]);
    day = workdayReducer(day, { type: "toggleCheck", item: "photos" });
    day = workdayReducer(day, { type: "toggleCheck", item: "vacuum" });
    expect(day.jobs.a.checked).toEqual(["photos"]);
    expect(missingChecklist(day.jobs.a)).toEqual(["vacuum", "floorProtection"]);
  });
});
