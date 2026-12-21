/**
 * Rules of Settings → «Сервер и обновления» (S-24, A-27), pure so that the
 * Phase B settings service reuses them (docs/BACKEND.md §18–19).
 *
 * The prototype runs nothing on a server: every function returns a new demo
 * state. Phase B sends the same commands (`check`, `install <version>`,
 * `rollback`, `reboot`) to the updater agent through the worker. Every
 * change checks `canEditSettings` (owner only) itself, not only the screen.
 */
import { canEditSettings } from "@/lib/permissions";
import type { Role } from "@/demo/types";
import type { ServerHealthNow } from "./server-health-data";
import {
  healthAlerts,
  nightRebootAt,
  rebootDowntimeMinutes,
  releases,
  rollbackMinutes,
  stepSeconds,
  updateSteps,
  type HistoryEntry,
  type Release,
  type ServerHealth,
  type ServerState,
  type StepRun,
  type UpdateRun,
} from "@/demo/server";

function assertOwner(role: Role, what: string): void {
  if (!canEditSettings(role)) throw new Error(`Role ${role} cannot ${what}`);
}

export function releaseOf(version: string): Release | undefined {
  return releases.find((r) => r.version === version);
}

/** "v0.4.0" > "v0.3.2" by SemVer numbers. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/, "").split(".").map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** Newest known release above the installed one, or null. */
export function newestRelease(installed: string): string | null {
  const newer = releases.filter((r) => compareVersions(r.version, installed) > 0);
  if (newer.length === 0) return null;
  return newer.reduce((best, r) => (compareVersions(r.version, best.version) > 0 ? r : best)).version;
}

export function isUpdating(state: ServerState): boolean {
  return state.lastRun.outcome === "running";
}

/**
 * «Проверить обновления» (`check`), owner only: records the time of the check
 * and whether a newer release exists. It installs nothing.
 */
export function checkForUpdates(role: Role, state: ServerState, now: string): ServerState {
  assertOwner(role, "check for updates");
  return { ...state, lastCheckAt: now, available: newestRelease(state.installed) };
}

/** Whole minutes a run took, rounded up (450 s → 8 min, as in the mockup). */
export function runMinutes(steps: readonly StepRun[]): number {
  const seconds = steps.reduce((sum, s) => sum + (s.seconds ?? 0), 0);
  return Math.ceil(seconds / 60);
}

/** Expected length of a full install (all five steps), for the confirmation: 450 s → 8 min. */
export function expectedInstallMinutes(): number {
  return runMinutes(updateSteps.map((step) => ({ step, status: "pending", seconds: stepSeconds[step] })));
}

/**
 * «Установить vX» (`install`), owner only. Starts the five steps of §18: the
 * fresh backup is first, so nothing changes before a copy exists. The
 * screen asks for confirmation first; Phase B also asks for the password or
 * 2FA again (BACKEND §18.2).
 */
export function beginInstall(role: Role, state: ServerState, now: string): ServerState {
  assertOwner(role, "install updates");
  if (isUpdating(state)) throw new Error("An update is already running");
  const target = state.available;
  if (!target || compareVersions(target, state.installed) <= 0)
    throw new Error("No newer release to install");
  const run: UpdateRun = {
    version: target,
    fromVersion: state.installed,
    startedAt: now,
    migrations: releaseOf(target)?.migrations ?? 0,
    steps: updateSteps.map((step, i) => ({ step, status: i === 0 ? "running" : "pending" })),
    outcome: "running",
  };
  return { ...state, lastRun: run };
}

/**
 * Finishes the running step and starts the next one. After the health check
 * a healthy release becomes the installed version (the old one stays as
 * `previous`); an unhealthy one is rolled back by itself and the installed
 * version does not change (§18.2 step 6). Both end in the history.
 */
export function advanceInstall(state: ServerState, now: string, healthy = true): ServerState {
  const run = state.lastRun;
  if (run.outcome !== "running") return state;
  const index = run.steps.findIndex((s) => s.status === "running");
  if (index < 0) return state;
  const current = run.steps[index];
  const failed = current.step === "health" && !healthy;
  const steps = run.steps.map((s, i): StepRun => {
    if (i === index) return { ...s, status: failed ? "failed" : "done", seconds: stepSeconds[s.step] };
    if (i === index + 1) return { ...s, status: "running" };
    return s;
  });
  if (index < steps.length - 1) return { ...state, lastRun: { ...run, steps } };

  const entry: HistoryEntry = {
    id: `upd-${run.version}-${now}`,
    kind: "install",
    version: run.version,
    at: run.startedAt,
    by: "owner",
    minutes: runMinutes(steps),
    result: failed ? "rolledBack" : "ok",
  };
  const history = [entry, ...state.history];
  if (failed) return { ...state, lastRun: { ...run, steps, outcome: "rolledBack" }, history };
  const reboot = releaseOf(run.version)?.requiresReboot ? { ...state.reboot, required: true } : state.reboot;
  return {
    ...state,
    installed: run.version,
    previous: run.fromVersion,
    available: newestRelease(run.version),
    lastRun: { ...run, steps, outcome: "ok" },
    history,
    reboot,
  };
}

/**
 * «Вернуть прошлую версию» (`rollback`), owner only: back to the image kept
 * as `previous`. The release that was left stays available to install again.
 */
export function rollbackToPrevious(role: Role, state: ServerState, now: string): ServerState {
  assertOwner(role, "roll back the panel");
  if (isUpdating(state)) throw new Error("An update is running");
  if (!state.previous) throw new Error("There is no previous version");
  const entry: HistoryEntry = {
    id: `rb-${state.previous}-${now}`,
    kind: "rollback",
    version: state.previous,
    at: now,
    by: "owner",
    minutes: rollbackMinutes,
    result: "ok",
  };
  return {
    ...state,
    installed: state.previous,
    previous: null,
    available: newestRelease(state.previous),
    history: [entry, ...state.history],
  };
}

/**
 * «Перезагрузить ночью в 04:15» / «Сейчас» (`reboot`), owner only. At night
 * it is only scheduled (and can be cancelled); now it restarts the server,
 * clears the flag and resets the uptime.
 */
export function scheduleReboot(
  role: Role,
  state: ServerState,
  when: "night" | "now",
  now: string,
): ServerState {
  assertOwner(role, "reboot the server");
  if (!state.reboot.required) throw new Error("No reboot is needed");
  if (when === "night") return { ...state, reboot: { required: true, scheduledFor: nightRebootAt } };
  if (isUpdating(state)) throw new Error("An update is running");
  const entry: HistoryEntry = {
    id: `reboot-${now}`,
    kind: "reboot",
    version: state.installed,
    at: now,
    by: "owner",
    minutes: rebootDowntimeMinutes,
    result: "ok",
  };
  return {
    ...state,
    reboot: { required: false, scheduledFor: null },
    upSince: now,
    history: [entry, ...state.history],
  };
}

export function cancelNightReboot(role: Role, state: ServerState): ServerState {
  assertOwner(role, "change the reboot");
  return { ...state, reboot: { ...state.reboot, scheduledFor: null } };
}

/** Whole days the server has been up. */
export function uptimeDays(upSince: string, now: string): number {
  return Math.max(0, Math.floor((new Date(now).getTime() - new Date(upSince).getTime()) / 86_400_000));
}

export type Tone = "normal" | "good" | "warn" | "bad";

export interface HealthTile {
  id: "cpu" | "memory" | "disk" | "latency";
  /** Width of the meter, 0–100. */
  percent: number;
  tone: Tone;
}

const clamp = (n: number) => Math.min(100, Math.max(0, Math.round(n)));

/**
 * The four meters of «Здоровье сервера» with the alert thresholds of §19:
 * CPU load above 1,5 × cores, memory above 90%, free disk below 15%. The
 * response-time meter is a share of one second; `ASSUMPTION`: amber from
 * 500 ms or 1% errors, red from 1 s or 5% errors.
 */
export function healthTiles(h: ServerHealth): HealthTile[] {
  const cpu = (h.cpuLoad / h.cores) * 100;
  const memory = (h.memoryUsedMiB / h.memoryTotalMiB) * 100;
  const disk = (h.diskUsedGb / h.diskTotalGb) * 100;
  const diskFree = 100 - disk;
  const latencyTone: Tone =
    h.p95Ms >= 1000 || h.errorRateBp >= 500
      ? "bad"
      : h.p95Ms >= 500 || h.errorRateBp >= 100
        ? "warn"
        : "good";
  return [
    {
      id: "cpu",
      percent: clamp(cpu),
      tone: h.cpuLoad > healthAlerts.cpuLoadMaxPerCore * h.cores ? "bad" : "normal",
    },
    { id: "memory", percent: clamp(memory), tone: memory > healthAlerts.memoryMaxPercent ? "bad" : "normal" },
    { id: "disk", percent: clamp(disk), tone: diskFree < healthAlerts.diskFreeMinPercent ? "bad" : "normal" },
    { id: "latency", percent: clamp(h.p95Ms / 10), tone: latencyTone },
  ];
}

/**
 * The live numbers (B-44b) in the shape the meters read; null when the server
 * has not sent processor, memory and disk yet. The response time is not
 * measured yet, so it is 0 here and the screen says so.
 */
export function liveHealth(now: ServerHealthNow | null): ServerHealth | null {
  if (!now) return null;
  const { cpuLoad, cores, memoryUsedMiB, memoryTotalMiB, diskUsedMiB, diskTotalMiB } = now;
  if (
    cpuLoad === null ||
    !cores ||
    memoryUsedMiB === null ||
    !memoryTotalMiB ||
    diskUsedMiB === null ||
    !diskTotalMiB
  )
    return null;
  return {
    cpuLoad,
    cores,
    memoryUsedMiB,
    memoryTotalMiB,
    diskUsedGb: Math.round(diskUsedMiB / 1024),
    diskTotalGb: Math.round(diskTotalMiB / 1024),
    p95Ms: 0,
    errorRateBp: 0,
  };
}

/** Whole days since the server started, from its uptime in seconds. */
export function uptimeDaysOf(seconds: number | null): number | null {
  return seconds === null ? null : Math.floor(seconds / 86_400);
}
