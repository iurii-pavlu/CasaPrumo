import { describe, expect, it } from "vitest";
import {
  MIN_PHOTOS_AFTER,
  canFinish,
  createWorkday,
  missingChecklist,
  workdayFrom,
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

  it("keeps the client's answer about the photos only while the job runs (C-03)", () => {
    const yes = { type: "photoConsent", answer: "anonymous" } as const;
    expect(run(createWorkday(jobs("a"), 0, ALL), yes).jobs.a.photoConsent).toBeUndefined();
    const day = run(createWorkday(jobs("a"), 0, ALL), { type: "start", at: T0 }, yes);
    expect(day.jobs.a.photoConsent).toBe("anonymous");
    expect(run(day, { type: "photoConsent", answer: "no" }).jobs.a.photoConsent).toBe("no");
    // The client declined at the office: the phone changes nothing.
    const declined = { ...day.jobs.a, photoConsent: "no", photoConsentLocked: true } as const;
    const locked = run(day, { type: "sync", id: "a", progress: declined }, yes);
    expect(locked.jobs.a.photoConsent).toBe("no");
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

describe("installer workday with the database (B-21a)", () => {
  const stored = {
    a: {
      status: "awaitingPayment" as const,
      required: ALL,
      checked: ALL,
      photosAfter: 2,
      startedAt: T0,
      finishedAt: T1,
    },
    b: { status: "running" as const, required: ALL, checked: [], photosAfter: 0, startedAt: T1 },
    c: { status: "ready" as const, required: ALL, checked: [], photosAfter: 0 },
  };

  it("opens the running job after a reload, then the first not started", () => {
    expect(workdayFrom(["a", "b", "c"], stored, 3, 2).currentId).toBe("b");
    const { b: _b, ...rest } = stored;
    void _b;
    expect(workdayFrom(["a", "b", "c"], rest, 3, 2).currentId).toBe("c");
    expect(workdayFrom(["a"], { a: stored.a }, 3, 2).currentId).toBe("a");
    expect(workdayFrom([], {}, 3, 2).currentId).toBeNull();
  });

  it("uses the min photos setting for Finish", () => {
    const job = { ...stored.b, checked: ALL, photosAfter: 2 };
    expect(canFinish(job, 2)).toBe(true);
    expect(canFinish(job, 3)).toBe(false);
    const day = run({ ...workdayFrom(["b"], { b: job }, 0, 3) }, { type: "finish", at: T1 });
    expect(day.jobs.b.status).toBe("running");
  });

  it("applies the server's answer for one job as it is", () => {
    const day = run(workdayFrom(["b", "c"], { b: stored.b, c: stored.c }, 0, 2), {
      type: "sync",
      id: "b",
      progress: { ...stored.b, photosAfter: 1 },
    });
    expect(day.jobs.b.photosAfter).toBe(1);
    expect(run(day, { type: "sync", id: "zzz", progress: stored.c })).toBe(day);
  });

  it("opens a job waiting for its Pix only when none is running", () => {
    const running = workdayFrom(["a", "b"], { a: stored.a, b: stored.b }, 0, 2);
    expect(run(running, { type: "select", id: "a" }).currentId).toBe("b");
    const idle = workdayFrom(["a", "c"], { a: stored.a, c: stored.c }, 0, 2);
    expect(run(idle, { type: "select", id: "a" }).currentId).toBe("a");
  });

  it("starts again from fresh data", () => {
    const fresh = workdayFrom(["c"], { c: stored.c }, 5, 2);
    expect(run(createWorkday(jobs("x"), 0), { type: "reset", workday: fresh })).toBe(fresh);
  });
});
