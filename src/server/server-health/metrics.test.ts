import { describe, expect, it } from "vitest";
import { alertTexts, hourOf, problemsOf, usedPercent, type ServerMetricsRow } from "./metrics";

const base = new Date("2026-12-21T12:00:00Z").getTime();
const row = (minute: number, patch: Partial<ServerMetricsRow> = {}): ServerMetricsRow => ({
  resolution: "minute",
  ts: new Date(base + minute * 60_000),
  samples: 1,
  load1X100: 40,
  load5X100: 40,
  load15X100: 40,
  cores: 4,
  memUsedMib: 3000,
  memTotalMib: 8000,
  swapUsedMib: 0,
  swapTotalMib: 0,
  diskUsedMib: 20_000,
  diskTotalMib: 80_000,
  uptimeSeconds: 1000,
  dbSizeMib: 50,
  dbConnections: 5,
  queueBacklog: 0,
  walLagMinutes: 1,
  backupAgeMinutes: 60,
  ...patch,
});
/** `count` minutes ending at minute 0, newest first. */
const last = (count: number, patch: Partial<ServerMetricsRow> = {}) =>
  Array.from({ length: count }, (_, i) => row(-i, patch));

describe("server health alerts (B-44a, BACKEND §19)", () => {
  it("finds nothing on a healthy server", () => {
    expect(problemsOf(last(15))).toEqual([]);
    expect(problemsOf([])).toEqual([]);
  });

  it("disk: free below 15% at once", () => {
    expect(problemsOf([row(0, { diskUsedMib: 69_000, diskTotalMib: 80_000 })])).toEqual(["disk"]);
    expect(problemsOf([row(0, { diskUsedMib: 67_000, diskTotalMib: 80_000 })])).toEqual([]);
  });

  it("memory: above 90% for 10 minutes in a row", () => {
    const full = { memUsedMib: 7500, memTotalMib: 8000 };
    expect(problemsOf(last(10, full))).toEqual(["memory"]);
    expect(problemsOf(last(9, full))).toEqual([]);
    // One minute below 90% inside the window breaks it.
    const broken = last(10, full);
    broken[4] = row(-4);
    expect(problemsOf(broken)).toEqual([]);
    // A missing minute (the worker was down) breaks it too.
    expect(
      problemsOf([
        ...last(5, full),
        ...last(6, full).map((r) => ({ ...r, ts: new Date(r.ts.getTime() - 360_000) })),
      ]),
    ).toEqual([]);
  });

  it("load: above 1.5 × cores for 15 minutes in a row", () => {
    expect(problemsOf(last(15, { load1X100: 601, cores: 4 }))).toEqual(["load"]);
    expect(problemsOf(last(15, { load1X100: 600, cores: 4 }))).toEqual([]);
    expect(problemsOf(last(14, { load1X100: 900, cores: 4 }))).toEqual([]);
  });

  it("says the numbers in each language", () => {
    const disk = alertTexts("disk", row(0, { diskUsedMib: 72_704, diskTotalMib: 81_920 }));
    expect(disk.ru).toContain("свободно 11% (9,0 ГБ)");
    expect(disk["pt-BR"]).toContain("11% livre (9,0 GB)");
    expect(alertTexts("load", row(0, { load1X100: 712 })).ru).toContain("нагрузка 7,12 на 4 ядра");
    expect(usedPercent(null, 10)).toBeNull();
  });

  it("averages an hour, keeping the machine's sizes from its last minute", () => {
    const minutes = [
      row(0, { load1X100: 10, memTotalMib: 8000 }),
      row(1, { load1X100: 31, memTotalMib: 16000, walLagMinutes: null }),
    ];
    const hour = hourOf(new Date(base), minutes);
    expect(hour).toMatchObject({
      resolution: "hour",
      samples: 2,
      load1X100: 21,
      memTotalMib: 16000,
      walLagMinutes: 1,
    });
  });
});
