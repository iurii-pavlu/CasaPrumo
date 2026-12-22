import { describe, expect, it } from "vitest";
import type { ServerUpdatesLive } from "./server-updates-data";
import {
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
    waiting: false,
    ok: true,
    errorCode: null,
    message: null,
    ...patch,
  },
});

describe("server updates screen rules", () => {
  it("offers install, rollback and check only when the agent can take them", () => {
    expect(installTarget(base)).toBe("0.4.0");
    expect(canRollback(base)).toBe(true);
    expect(canCheck(base)).toBe(true);
    for (const agent of ["not_set_up", "unreachable", "bad_answer", "never"] as const) {
      const u = { ...base, agent };
      expect(blocker(u)).toBe("agent");
      expect(installTarget(u)).toBeNull();
      expect(canRollback(u)).toBe(false);
      expect(canCheck(u)).toBe(false);
    }
    const waiting = request({ waiting: true, ok: null });
    expect(blocker(waiting)).toBe("waiting");
    expect(canCheck(waiting)).toBe(false);
    expect(installTarget({ ...base, busy: true })).toBeNull();
    const running = { ...base, run: { ...run, outcome: "running" as const } };
    expect(blocker(running)).toBe("busy");
    expect(isActive(running)).toBe(true);
    expect(isActive(base)).toBe(false);
    // A scheduled restart stops install and rollback (the agent refuses them too).
    const scheduled = {
      ...base,
      reboot: { required: true, packages: [], scheduledFor: "2026-12-23T07:15:00Z" },
    };
    expect(installTarget(scheduled)).toBeNull();
    expect(canRollback(scheduled)).toBe(false);
    expect(canRollback({ ...base, previousVersion: null })).toBe(false);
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
    // An old answer leaves the screen.
    expect(requestView(request({ requestedAt: "2026-12-22T14:00:00Z" }), NOW).kind).toBe("none");
  });

  it("names the database after a failed install only", () => {
    expect(databaseNote({ kind: "install", outcome: "rolled_back", migrated: true })).toBe("changed");
    expect(databaseNote({ kind: "install", outcome: "failed", migrated: null })).toBe("unknown");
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
