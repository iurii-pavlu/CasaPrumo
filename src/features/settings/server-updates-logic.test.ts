import { describe, expect, it } from "vitest";
import type { ServerUpdatesLive } from "./server-updates-data";
import {
  awaitingSync,
  blocker,
  canCheck,
  canRollback,
  databaseNote,
  installTarget,
  isActive,
  minutesOf,
  nightRebootAt,
  noteLines,
  requestView,
} from "./server-updates-logic";

// B-43b-2: what the «Сервер и обновления» screen offers on a real server.

const NOW = new Date("2026-12-22T15:00:00Z");

const base: ServerUpdatesLive = {
  agent: "ok",
  syncedAt: "2026-12-22T14:59:30Z",
  version: "0.3.2",
  previousVersion: "0.3.1",
  busy: false,
  lastCheckAt: "2026-12-22T07:30:00Z",
  latest: { version: "0.4.0", publishedAt: null, notes: "", migrations: 2, requiresReboot: false },
  next: "0.4.0",
  run: null,
  reboot: { required: false, packages: [], scheduledFor: null },
  certificateUntil: null,
  containers: [],
  request: null,
  history: [],
};

const request = (patch: Partial<NonNullable<ServerUpdatesLive["request"]>>) => ({
  ...base,
  request: {
    id: "r1",
    command: "install" as const,
    version: "0.4.0",
    at: null,
    requestedAt: "2026-12-22T14:58:00Z",
    sentAt: "2026-12-22T14:58:02Z",
    answeredAt: "2026-12-22T14:58:05Z",
    waiting: false,
    ok: true,
    errorCode: null,
    message: null,
    ...patch,
  },
});

describe("server updates screen rules", () => {
  it("offers install, rollback and check only when the agent can take them", () => {
    expect(installTarget(base, NOW)).toBe("0.4.0");
    expect(canRollback(base, NOW)).toBe(true);
    expect(canCheck(base)).toBe(true);
    for (const agent of ["not_set_up", "unreachable", "bad_answer", "never"] as const) {
      const u = { ...base, agent };
      expect(blocker(u, NOW)).toBe("agent");
      expect(installTarget(u, NOW)).toBeNull();
      expect(canRollback(u, NOW)).toBe(false);
      expect(canCheck(u)).toBe(false);
    }
    const waiting = request({ waiting: true, ok: null });
    expect(blocker(waiting, NOW)).toBe("waiting");
    expect(canCheck(waiting)).toBe(false);
    expect(installTarget({ ...base, busy: true }, NOW)).toBeNull();
    const running = { ...base, run: { ...run, outcome: "running" as const } };
    expect(blocker(running, NOW)).toBe("busy");
    expect(isActive(running, NOW)).toBe(true);
    expect(isActive(base, NOW)).toBe(false);
    // A scheduled restart stops install and rollback (the agent refuses them too).
    const scheduled = {
      ...base,
      reboot: { required: true, packages: [], scheduledFor: "2026-12-23T07:15:00Z" },
    };
    expect(installTarget(scheduled, NOW)).toBeNull();
    expect(canRollback(scheduled, NOW)).toBe(false);
    expect(canRollback({ ...base, previousVersion: null }, NOW)).toBe(false);
  });

  it("says what became of the newest command, never «refused» for silence", () => {
    expect(requestView(base, NOW)).toEqual({ kind: "none" });
    expect(requestView(request({ waiting: true, ok: null }), NOW).kind).toBe("waiting");
    expect(requestView(request({}), NOW).kind).toBe("accepted");
    for (const code of ["NO_ANSWER", "LOST", "BAD_ANSWER"])
      expect(requestView(request({ ok: false, errorCode: code }), NOW).kind).toBe("unknown");
    expect(requestView(request({ ok: false, errorCode: "EXPIRED" }), NOW).kind).toBe("expired");
    expect(requestView(request({ ok: false, errorCode: "BUSY", message: "busy" }), NOW)).toEqual({
      kind: "refused",
      command: "install",
      code: "BUSY",
      message: "busy",
    });
    // Not sent after 5 minutes: the worker is probably down, and it will not be sent.
    const old = { waiting: true, ok: null, answeredAt: null, requestedAt: "2026-12-22T14:50:00Z" };
    expect(requestView(request({ ...old, sentAt: null }), NOW).kind).toBe("stalled");
    // Sent, then no answer for 5 minutes: it may be running, never "will not run" (T1).
    expect(requestView(request({ ...old, sentAt: "2026-12-22T14:50:02Z" }), NOW).kind).toBe("unknown");
    // A check may take up to 6 minutes: it keeps waiting.
    expect(requestView(request({ ...old, command: "check", sentAt: "2026-12-22T14:50:02Z" }), NOW).kind).toBe(
      "waiting",
    );
    // An old answer leaves the screen.
    expect(requestView(request({ requestedAt: "2026-12-22T14:00:00Z" }), NOW).kind).toBe("none");
  });

  it("keeps following an accepted command until the state is synced after it (S2)", () => {
    for (const command of ["install", "rollback", "reboot"] as const) {
      // Accepted at 14:58:05, last synced at 14:58:00: the screen does not know what started.
      const accepted = { ...request({ command }), syncedAt: "2026-12-22T14:58:00Z" };
      expect(awaitingSync(accepted, NOW)).toBe(true);
      expect(isActive(accepted, NOW)).toBe(true);
      expect(blocker(accepted, NOW)).toBe("waiting");
      expect(installTarget(accepted, NOW)).toBeNull();
      // Synced after the answer: back to normal.
      const synced = { ...accepted, syncedAt: "2026-12-22T14:58:30Z" };
      expect(awaitingSync(synced, NOW)).toBe(false);
      expect(blocker(synced, NOW)).toBeNull();
    }
    // Silence after sending is followed too; a refusal is not, nor a check.
    const unknown = { ...request({ ok: false, errorCode: "NO_ANSWER" }), syncedAt: "2026-12-22T14:58:00Z" };
    expect(isActive(unknown, NOW)).toBe(true);
    const refused = { ...request({ ok: false, errorCode: "BUSY" }), syncedAt: "2026-12-22T14:58:00Z" };
    expect(isActive(refused, NOW)).toBe(false);
    expect(isActive({ ...request({ command: "check" }), syncedAt: "2026-12-22T14:58:00Z" }, NOW)).toBe(false);
  });

  it("names the database after a failed install only", () => {
    expect(databaseNote({ kind: "install", outcome: "rolled_back", migrated: true })).toBe("changed");
    expect(databaseNote({ kind: "install", outcome: "failed", migrated: null })).toBe("unknown");
    // The rollback did not finish either: nothing is known to run.
    expect(databaseNote({ kind: "install", outcome: "failed", migrated: true })).toBe("changedFailed");
    expect(databaseNote({ kind: "install", outcome: "rolled_back", migrated: false })).toBe("unchanged");
    expect(databaseNote({ kind: "install", outcome: "done", migrated: true })).toBeNull();
    expect(databaseNote({ kind: "install", outcome: "aborted", migrated: false })).toBeNull();
    expect(databaseNote({ kind: "rollback", outcome: "failed", migrated: null })).toBeNull();
  });

  it("reads the release notes as plain lines", () => {
    const notes =
      "## [0.4.0]\nIntro\n- **Calculadora** de orçamento\n* Pedido de [avaliação](https://x)\n```\nCP_APP_IMAGE=x\n```";
    expect(noteLines(notes)).toEqual(["Calculadora de orçamento", "Pedido de avaliação"]);
  });

  it("puts the night restart at the next 04:15 in São Paulo, within 24 hours", () => {
    expect(nightRebootAt(new Date("2026-12-22T15:00:00Z"))).toBe("2026-12-23T04:15:00-03:00");
    // 03:00 in São Paulo: tonight's 04:15 is still ahead.
    expect(nightRebootAt(new Date("2026-12-22T06:00:00Z"))).toBe("2026-12-22T04:15:00-03:00");
    // 04:14 there: too close, the next night.
    expect(nightRebootAt(new Date("2026-12-22T07:14:00Z"))).toBe("2026-12-23T04:15:00-03:00");
    // 23:30 there (02:30 UTC the next day).
    expect(nightRebootAt(new Date("2026-12-23T02:30:00Z"))).toBe("2026-12-23T04:15:00-03:00");
    expect(minutesOf(450)).toBe(8);
    expect(minutesOf(null)).toBeNull();
  });
});

const run = {
  id: "0123456789abcdef",
  kind: "install" as const,
  version: "0.4.0",
  fromVersion: "0.3.2",
  startedAt: "2026-12-22T14:50:00Z",
  endedAt: null,
  seconds: null,
  outcome: "done" as const,
  message: null,
  migrated: null,
  beforeMigrationAt: null,
  migrations: 2,
  steps: [],
};
