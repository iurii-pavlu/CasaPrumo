import { describe, expect, it } from "vitest";
import { parseCron, previousRun } from "./cron";
import { jobs } from "./registry";
import { JOBS_TIME_ZONE } from "./types";

const SP = JOBS_TIME_ZONE;
const at = (iso: string) => new Date(iso);

describe("previousRun (S6)", () => {
  it("finds the last due time in São Paulo, at or before the moment", () => {
    // 02:30 São Paulo = 05:30 UTC (no summer time since 2019).
    expect(previousRun("30 2 * * *", at("2026-12-22T06:00:00Z"), SP)).toEqual(at("2026-12-22T05:30:00Z"));
    expect(previousRun("30 2 * * *", at("2026-12-22T05:30:00Z"), SP)).toEqual(at("2026-12-22T05:30:00Z"));
    expect(previousRun("30 2 * * *", at("2026-12-22T05:29:59Z"), SP)).toEqual(at("2026-12-21T05:30:00Z"));
    expect(previousRun("*/15 * * * *", at("2026-12-22T12:44:10Z"), SP)).toEqual(at("2026-12-22T12:30:00Z"));
    expect(previousRun("* * * * *", at("2026-12-22T12:44:10Z"), SP)).toEqual(at("2026-12-22T12:44:00Z"));
    expect(previousRun("5 * * * *", at("2026-12-22T12:04:00Z"), SP)).toEqual(at("2026-12-22T11:05:00Z"));
  });

  it("reads days of the week and of the month", () => {
    // Sundays at 04:00: Tuesday 22/12/2026 → Sunday 20/12.
    expect(previousRun("0 4 * * 0", at("2026-12-22T12:00:00Z"), SP)).toEqual(at("2026-12-20T07:00:00Z"));
    expect(previousRun("0 4 * * 7", at("2026-12-22T12:00:00Z"), SP)).toEqual(at("2026-12-20T07:00:00Z"));
    expect(previousRun("0 9 1 * *", at("2026-12-22T12:00:00Z"), SP)).toEqual(at("2026-12-01T12:00:00Z"));
    expect(previousRun("0 9 1-5 6 *", at("2026-12-22T12:00:00Z"), SP)).toBeNull();
    // Both restricted: either one (the 15th, or a Monday).
    expect(previousRun("0 0 15 * 1", at("2026-12-17T12:00:00Z"), SP)).toEqual(at("2026-12-15T03:00:00Z"));
  });

  it("refuses what it cannot read", () => {
    expect(() => parseCron("every hour")).toThrow();
    expect(() => parseCron("61 * * * *")).toThrow();
    expect(() => parseCron("*/0 * * * *")).toThrow();
  });

  it("reads every schedule in the registry", () => {
    for (const job of jobs.filter((j) => j.schedule))
      expect(previousRun(job.schedule!, at("2026-12-22T12:00:00Z"), SP), job.name).not.toBeNull();
  });
});
