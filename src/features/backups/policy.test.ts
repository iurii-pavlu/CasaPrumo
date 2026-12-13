import { describe, expect, it } from "vitest";
import { backupRuns } from "@/demo/backups";
import { roles } from "@/lib/permissions";
import { fullBackupStatus, restoreTestStatus, walLag } from "./logic";
import {
  alertTime,
  defaultBackupSettings,
  policyWith,
  recentRuns,
  recordRestoreTest,
  runSeconds,
  saveBackupSettings,
  validateBackupSettings,
} from "./policy";

const now = "2026-12-07T17:42:00-03:00";

describe("backup schedule and retention", () => {
  it("defaults follow BACKEND §9", () => {
    expect(defaultBackupSettings).toEqual({
      fullAt: "03:00",
      retention: { daily: 7, weekly: 4, monthly: 12 },
    });
    expect(policyWith(defaultBackupSettings)).toMatchObject({
      alertIfMissingBy: "04:00",
      walMaxLagMinutes: 5,
    });
  });

  it("the alert is one hour after the backup", () => {
    expect(alertTime("02:00")).toBe("03:00");
    expect(alertTime("03:00")).toBe("04:00");
  });

  it("the backup ends before the night reboot: nothing after 03:00", () => {
    const later = { ...defaultBackupSettings, fullAt: "04:00" };
    expect(validateBackupSettings(later)).toEqual({ fullAt: "time" });
  });

  it("never keeps fewer copies than the policy", () => {
    const fewer = { ...defaultBackupSettings, retention: { daily: 6, weekly: 4, monthly: 12 } };
    expect(validateBackupSettings(fewer)).toEqual({ daily: "tooFew" });
    const more = { fullAt: "02:00", retention: { daily: 14, weekly: 8, monthly: 24 } };
    expect(validateBackupSettings(more)).toEqual({});
    expect(validateBackupSettings({ ...more, fullAt: "14:00" })).toEqual({ fullAt: "time" });
    expect(validateBackupSettings({ ...more, retention: { ...more.retention, weekly: NaN } })).toEqual({
      weekly: "tooFew",
    });
    expect(validateBackupSettings({ ...more, retention: { ...more.retention, monthly: 61 } })).toEqual({
      monthly: "tooMany",
    });
  });

  it("only the owner saves, and only a valid draft", () => {
    const draft = { fullAt: "02:00", retention: { daily: 14, weekly: 4, monthly: 12 } };
    for (const role of roles.filter((r) => r !== "owner"))
      expect(() => saveBackupSettings(role, defaultBackupSettings, draft)).toThrow();
    expect(saveBackupSettings("owner", defaultBackupSettings, draft)).toEqual({
      settings: draft,
      changed: true,
    });
    expect(saveBackupSettings("owner", defaultBackupSettings, defaultBackupSettings).changed).toBe(false);
    expect(() =>
      saveBackupSettings("owner", defaultBackupSettings, {
        ...draft,
        retention: { ...draft.retention, daily: 1 },
      }),
    ).toThrow();
  });

  it("an earlier backup time moves the alert: no copy by 02:00 is late at 03:30", () => {
    const early = "2026-12-08T03:30:00-03:00";
    expect(fullBackupStatus(backupRuns, early).state).toBe("pending");
    expect(fullBackupStatus(backupRuns, early, alertTime("01:00")).state).toBe("late");
    expect(walLag(backupRuns, now, 1)?.ok).toBe(false);
  });
});

describe("restore test on demand", () => {
  it("appends one record and changes nothing else", () => {
    const next = recordRestoreTest("owner", backupRuns, now, "br-test");
    expect(next).toHaveLength(backupRuns.length + 1);
    expect(next.slice(0, backupRuns.length)).toEqual(backupRuns);
    expect(next.at(-1)).toMatchObject({ id: "br-test", kind: "restore_test", status: "ok", startedAt: now });
    expect(Object.isFrozen(backupRuns)).toBe(true);
    // The next monthly test is then the first Sunday of January.
    expect(restoreTestStatus(next, now)).toMatchObject({ next: "2027-01-03", overdue: false });
  });

  it("is owner-only and needs a successful full backup", () => {
    for (const role of roles.filter((r) => r !== "owner"))
      expect(() => recordRestoreTest(role, backupRuns, now, "x")).toThrow();
    expect(() => recordRestoreTest("owner", [], now, "x")).toThrow();
  });
});

describe("recent runs", () => {
  it("newest first, with durations", () => {
    const recent = recentRuns(backupRuns, 3);
    expect(recent.map((r) => r.id)).toEqual(["br-0701-wal", "br-0701-verify", "br-0701-files"]);
    expect(runSeconds(backupRuns[0])).toBe(240);
  });
});
