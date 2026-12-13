import { describe, expect, it } from "vitest";
import { backupRuns, type BackupRun } from "@/demo/backups";
import { company } from "@/demo/company";
import {
  fullBackupStatus,
  localDate,
  localTime,
  nextFirstSunday,
  offsiteStatus,
  relativeDay,
  restoreTestStatus,
  toMegabytes,
  walLag,
} from "./logic";

const now = company.now; // Mon 07/12/2026 17:42 São Paulo

describe("backup cards (docs/BACKEND.md §9, docs/mockups/Log.dc.html)", () => {
  it("shows today's 03:00 full copy, 142 MB, checksum OK", () => {
    const full = fullBackupStatus(backupRuns, now);
    expect(full.state).toBe("ok");
    expect(localTime(full.run!.startedAt)).toBe("03:00");
    expect(toMegabytes(full.run!.sizeBytes!)).toBe(142);
    expect(full.run!.checksumOk).toBe(true);
  });

  it("reports a WAL lag of 2 minutes, within the 5-minute norm", () => {
    expect(walLag(backupRuns, now)).toEqual({ minutes: 2, ok: true });
  });

  it("has the last restore test on 06/12 and the next on 03/01", () => {
    const restore = restoreTestStatus(backupRuns, now);
    expect(localDate(restore.run!.startedAt)).toBe("2026-12-06");
    expect(restore.next).toBe("2027-01-03");
    expect(restore.overdue).toBe(false);
  });

  it("confirms today's offsite copy", () => {
    expect(offsiteStatus(backupRuns, now).ok).toBe(true);
  });
});

describe("backup alerts", () => {
  const yesterdayOnly = backupRuns.filter((r) => localDate(r.startedAt) !== "2026-12-07");

  it("is pending before 04:00 when today's copy has not run yet", () => {
    const s = fullBackupStatus(yesterdayOnly, "2026-12-07T02:30:00-03:00");
    expect(s.state).toBe("pending");
    expect(localDate(s.run!.startedAt)).toBe("2026-12-06");
  });

  it("is late from 04:00 with no successful copy today (Telegram alert time)", () => {
    expect(fullBackupStatus(yesterdayOnly, "2026-12-07T04:00:00-03:00").state).toBe("late");
  });

  it("is failed when today's latest run failed, and keeps the last good copy", () => {
    const failed: BackupRun = {
      id: "x",
      kind: "full",
      startedAt: "2026-12-07T03:00:00-03:00",
      status: "failed",
      location: "primary",
      error: "disk_full",
    };
    const s = fullBackupStatus([...yesterdayOnly, failed], now);
    expect(s.state).toBe("failed");
    expect(s.run?.id).toBe("br-0601-full");
  });

  it("flags WAL lag above the norm and missing WAL archiving", () => {
    expect(walLag(backupRuns, "2026-12-07T17:46:00-03:00")).toEqual({ minutes: 6, ok: false });
    expect(walLag([], now)).toBeNull();
  });

  it("marks the restore test overdue after the next first Sunday, or when it failed", () => {
    expect(restoreTestStatus(backupRuns, "2027-01-04T09:00:00-03:00").overdue).toBe(true);
    const failed = backupRuns.map((r) =>
      r.kind === "restore_test" ? { ...r, status: "failed" as const } : r,
    );
    expect(restoreTestStatus(failed, now).overdue).toBe(true);
    expect(restoreTestStatus(failed, now).failed).toBe(true);
    expect(restoreTestStatus(backupRuns, now).failed).toBe(false);
    expect(restoreTestStatus([], now)).toEqual({ failed: false, overdue: true });
  });

  it("does not trust an offsite check from another day", () => {
    expect(offsiteStatus(backupRuns, "2026-12-08T09:00:00-03:00").ok).toBe(false);
  });
});

describe("date helpers", () => {
  it("finds the first Sunday of the next month", () => {
    expect(nextFirstSunday("2026-12-06")).toBe("2027-01-03");
    expect(nextFirstSunday("2027-01-03")).toBe("2027-02-07");
    expect(nextFirstSunday("2027-07-04")).toBe("2027-08-01");
  });

  it("uses São Paulo time for dates near midnight UTC", () => {
    expect(localDate("2026-12-08T01:30:00Z")).toBe("2026-12-07");
    expect(localTime("2026-12-08T01:30:00Z")).toBe("22:30");
  });

  it("names today and yesterday", () => {
    expect(relativeDay("2026-12-07", "2026-12-07")).toBe("today");
    expect(relativeDay("2026-12-06", "2026-12-07")).toBe("yesterday");
    expect(relativeDay("2026-11-30", "2026-12-01")).toBe("yesterday");
    expect(relativeDay("2026-12-05", "2026-12-07")).toBe("date");
  });
});
