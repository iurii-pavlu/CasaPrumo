import { describe, expect, it } from "vitest";
import { serverState, type ServerState } from "@/demo/server";
import { roles } from "@/lib/permissions";
import {
  advanceInstall,
  beginInstall,
  cancelNightReboot,
  checkForUpdates,
  compareVersions,
  expectedInstallMinutes,
  healthTiles,
  liveHealth,
  newestRelease,
  rollbackToPrevious,
  runMinutes,
  scheduleReboot,
  uptimeDays,
  uptimeDaysOf,
} from "./server-logic";

const now = "2026-12-07T17:42:00-03:00";

/** Runs every step of an install to the end. */
function finish(state: ServerState, healthy = true): ServerState {
  let next = state;
  for (let i = 0; i < 10 && next.lastRun.outcome === "running"; i++)
    next = advanceInstall(next, now, healthy);
  return next;
}

describe("seed agrees with the mockup", () => {
  it("v0.3.2 installed, v0.4.0 available, last update 8 min, up 12 days", () => {
    expect(serverState.installed).toBe("v0.3.2");
    expect(serverState.available).toBe("v0.4.0");
    expect(runMinutes(serverState.lastRun.steps)).toBe(8);
    expect(uptimeDays(serverState.upSince, now)).toBe(12);
  });

  it("health meters: CPU 11%, memory 39%, disk 24%, latency green", () => {
    const tiles = healthTiles(serverState.health);
    expect(tiles.map((t) => [t.id, t.percent, t.tone])).toEqual([
      ["cpu", 11, "normal"],
      ["memory", 39, "normal"],
      ["disk", 24, "normal"],
      ["latency", 18, "good"],
    ]);
  });
});

describe("versions", () => {
  it("compares by SemVer numbers, not text", () => {
    expect(compareVersions("v0.10.0", "v0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("v0.3.2", "v0.3.2")).toBe(0);
    expect(newestRelease("v0.3.2")).toBe("v0.4.0");
    expect(newestRelease("v0.4.0")).toBeNull();
  });

  it("check finds the newer release and records the time", () => {
    const checked = checkForUpdates("owner", { ...serverState, available: null }, now);
    expect(checked.available).toBe("v0.4.0");
    expect(checked.lastCheckAt).toBe(now);
  });

  it("check is owner-only, also below the screen", () => {
    for (const role of roles.filter((r) => r !== "owner"))
      expect(() => checkForUpdates(role, serverState, now)).toThrow();
  });

  it("the confirmation quotes the length of all five steps (450 s → 8 min)", () => {
    expect(expectedInstallMinutes()).toBe(8);
  });
});

describe("install", () => {
  it("is owner-only, also below the screen", () => {
    for (const role of roles.filter((r) => r !== "owner"))
      expect(() => beginInstall(role, serverState, now)).toThrow();
  });

  it("starts with the fresh backup and runs the five steps in order", () => {
    let state = beginInstall("owner", serverState, now);
    expect(state.lastRun.steps.map((s) => s.status)).toEqual([
      "running",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    expect(state.lastRun.steps[0].step).toBe("backup");
    expect(state.installed).toBe("v0.3.2");
    expect(() => beginInstall("owner", state, now)).toThrow();
    state = advanceInstall(state, now);
    expect(state.lastRun.steps.map((s) => s.status)).toEqual([
      "done",
      "running",
      "pending",
      "pending",
      "pending",
    ]);
  });

  it("healthy: v0.4.0 is installed, v0.3.2 kept as previous, history grows", () => {
    const done = finish(beginInstall("owner", serverState, now));
    expect(done.lastRun.outcome).toBe("ok");
    expect(done.installed).toBe("v0.4.0");
    expect(done.previous).toBe("v0.3.2");
    expect(done.available).toBeNull();
    expect(done.history[0]).toMatchObject({ kind: "install", version: "v0.4.0", minutes: 8, result: "ok" });
    expect(done.history).toHaveLength(serverState.history.length + 1);
  });

  it("unhealthy: rolls back by itself and keeps the running version", () => {
    const done = finish(beginInstall("owner", serverState, now), false);
    expect(done.lastRun.outcome).toBe("rolledBack");
    expect(done.lastRun.steps.at(-1)?.status).toBe("failed");
    expect(done.installed).toBe("v0.3.2");
    expect(done.available).toBe("v0.4.0");
    expect(done.history[0]).toMatchObject({ version: "v0.4.0", result: "rolledBack" });
  });

  it("refuses when nothing newer is available", () => {
    expect(() => beginInstall("owner", { ...serverState, available: null }, now)).toThrow();
  });

  it("leaves the seed untouched", () => {
    finish(beginInstall("owner", serverState, now));
    expect(serverState.installed).toBe("v0.3.2");
    expect(Object.isFrozen(serverState.history)).toBe(true);
  });
});

describe("rollback", () => {
  it("returns to the previous image, owner only, and offers the newer one again", () => {
    expect(() => rollbackToPrevious("manager", serverState, now)).toThrow();
    const installed = finish(beginInstall("owner", serverState, now));
    const back = rollbackToPrevious("owner", installed, now);
    expect(back.installed).toBe("v0.3.2");
    expect(back.previous).toBeNull();
    expect(back.available).toBe("v0.4.0");
    expect(back.history[0]).toMatchObject({ kind: "rollback", version: "v0.3.2" });
    expect(() => rollbackToPrevious("owner", back, now)).toThrow();
  });

  it("is refused while an update runs", () => {
    expect(() => rollbackToPrevious("owner", beginInstall("owner", serverState, now), now)).toThrow();
  });
});

describe("reboot", () => {
  it("night only schedules it and can be cancelled", () => {
    const night = scheduleReboot("owner", serverState, "night", now);
    expect(night.reboot).toEqual({ required: true, scheduledFor: "04:15" });
    expect(cancelNightReboot("owner", night).reboot.scheduledFor).toBeNull();
  });

  it("now clears the flag, resets the uptime and is logged", () => {
    const rebooted = scheduleReboot("owner", serverState, "now", now);
    expect(rebooted.reboot.required).toBe(false);
    expect(uptimeDays(rebooted.upSince, now)).toBe(0);
    expect(rebooted.history[0]).toMatchObject({ kind: "reboot", version: "v0.3.2" });
    expect(() => scheduleReboot("owner", rebooted, "now", now)).toThrow();
  });

  it("is owner-only", () => {
    for (const role of roles.filter((r) => r !== "owner")) {
      expect(() => scheduleReboot(role, serverState, "now", now)).toThrow();
      expect(() => scheduleReboot(role, serverState, "night", now)).toThrow();
    }
  });
});

describe("health thresholds (BACKEND §19)", () => {
  const base = serverState.health;
  it("disk free below 15% is red", () => {
    expect(healthTiles({ ...base, diskUsedGb: 69 }).find((t) => t.id === "disk")?.tone).toBe("bad");
    expect(healthTiles({ ...base, diskUsedGb: 68 }).find((t) => t.id === "disk")?.tone).toBe("normal");
  });
  it("memory above 90% and CPU load above 1,5 × cores are red", () => {
    expect(healthTiles({ ...base, memoryUsedMiB: 7500 }).find((t) => t.id === "memory")?.tone).toBe("bad");
    expect(healthTiles({ ...base, cpuLoad: 6.1 }).find((t) => t.id === "cpu")?.tone).toBe("bad");
  });
  it("slow answers turn amber, then red", () => {
    expect(healthTiles({ ...base, p95Ms: 600 }).find((t) => t.id === "latency")?.tone).toBe("warn");
    expect(healthTiles({ ...base, p95Ms: 1200 }).find((t) => t.id === "latency")).toMatchObject({
      tone: "bad",
      percent: 100,
    });
  });
});

describe("live server health (B-44b)", () => {
  const full = {
    cpuLoad: 0.42,
    cores: 4,
    memoryUsedMiB: 3174,
    memoryTotalMiB: 8192,
    diskUsedMiB: 19_456,
    diskTotalMiB: 81_920,
    uptimeSeconds: 3 * 86_400 + 100,
    dbSizeMiB: 120,
    dbConnections: 8,
    queue: 0,
    walLagMinutes: 1,
    backupAgeMinutes: 300,
  };

  it("feeds the meters from the recorded numbers, disk in whole GB", () => {
    expect(liveHealth(full)).toEqual({
      cpuLoad: 0.42,
      cores: 4,
      memoryUsedMiB: 3174,
      memoryTotalMiB: 8192,
      diskUsedGb: 19,
      diskTotalGb: 80,
      p95Ms: 0,
      errorRateBp: 0,
    });
  });

  it("has nothing to show without processor, memory or disk", () => {
    expect(liveHealth(null)).toBeNull();
    expect(liveHealth({ ...full, cores: null })).toBeNull();
    expect(liveHealth({ ...full, diskTotalMiB: 0 })).toBeNull();
  });

  it("counts whole days of uptime", () => {
    expect(uptimeDaysOf(full.uptimeSeconds)).toBe(3);
    expect(uptimeDaysOf(null)).toBeNull();
  });
});
