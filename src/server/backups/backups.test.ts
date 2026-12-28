import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  backupFiles,
  backupNightly,
  backupOffsite,
  backupOverdueCheck,
  backupRetention,
  backupVerify,
  backupWalCheck,
} from "@/server/jobs/backups";
import { jobs } from "@/server/jobs/registry";
import { alertText, type BackupAlert } from "./alerts";
import { localDay } from "./config";
import { failureReason } from "./docker-driver";
import { evaluateWal, WAL_LAG_LIMIT_MS } from "./wal";
import { manifestChecksum, parseBackupList, userDataArgument } from "./walg";
import type { ArchiverStatus } from "./types";

const RUN_ID = "01a27b70-e2d8-7725-bd99-fb6513c78672";

// Shape of `wal-g backup-list --json --detail` from WAL-G v3.0.11 (recorded locally, values shortened).
const listed = (name: string, finish: string, userData?: unknown) => ({
  backup_name: name,
  time: finish,
  wal_file_name: name.slice(5),
  storage_name: "default",
  start_time: "2026-12-15T06:00:00.1Z",
  finish_time: finish,
  date_fmt: "%Y-%m-%dT%H:%M:%S.%fZ",
  hostname: "d9e9c5a67c81",
  data_dir: "/var/lib/postgresql/data",
  pg_version: 170012,
  start_lsn: 50331688,
  finish_lsn: 50331936,
  is_permanent: false,
  system_identifier: 7719632750200889379,
  uncompressed_size: 35039769,
  compressed_size: 6092515,
  ...(userData === undefined ? {} : { user_data: userData }),
});

describe("wal-g backup-list", () => {
  it("reads backups oldest first, with our attached data", () => {
    const out = JSON.stringify([
      listed("base_000000010000000000000005", "2026-12-15T06:01:00Z", {
        day: "2026-12-15",
        runId: RUN_ID,
        source: "schedule",
      }),
      listed("base_000000010000000000000003", "2026-12-14T06:01:00Z", { other: true }),
    ]);
    const list = parseBackupList(out);
    expect(list.map((b) => b.name)).toEqual([
      "base_000000010000000000000003",
      "base_000000010000000000000005",
    ]);
    expect(list[0].userData).toBeNull();
    expect(list[1].userData).toEqual({ day: "2026-12-15", runId: RUN_ID, source: "schedule" });
    expect(list[1].compressedSize).toBe(6092515);
    expect(list[1].finishLsn).toBe(50331936);
    expect(list[1].finishTime.toISOString()).toBe("2026-12-15T06:01:00.000Z");
  });

  it("reads the cluster's number exactly, although it does not fit a JavaScript number", () => {
    const out = JSON.stringify([listed("base_000000010000000000000003", "2026-12-14T06:01:00Z")]).replace(
      /"system_identifier":\d+/,
      '"system_identifier":7719632750200889379',
    );
    expect(parseBackupList(out)[0].systemId).toBe("7719632750200889379");
  });

  it("treats no output as no backups and refuses anything unexpected", () => {
    expect(parseBackupList("")).toEqual([]);
    expect(parseBackupList("null\n")).toEqual([]);
    expect(() => parseBackupList("INFO: something")).toThrow(/JSON/);
    expect(() =>
      parseBackupList(JSON.stringify([listed("base_x; rm -rf /", "2026-12-15T06:01:00Z")])),
    ).toThrow(/unexpected/);
  });

  it("attaches only checked user data", () => {
    expect(userDataArgument({ day: "2026-12-15", runId: RUN_ID, source: "manual" })).toBe(
      `{"day":"2026-12-15","runId":"${RUN_ID}","source":"manual"}`,
    );
    expect(() => userDataArgument({ day: "15/12", runId: RUN_ID, source: "manual" })).toThrow();
  });
});

describe("manifest checksum", () => {
  const a = `${"a".repeat(64)}  /backups/pg/basebackups_005/base_1/tar_partitions/part_1.tar.lz4`;
  const b = `${"b".repeat(64)}  /backups/pg/basebackups_005/base_1_backup_stop_sentinel.json`;
  const root = "/backups/pg/basebackups_005";

  it("does not depend on the order find lists files in, nor on the folder", () => {
    const one = manifestChecksum([a, b, ""], root);
    expect(manifestChecksum([b, a], `${root}/`)).toBe(one);
    const expected = createHash("sha256")
      .update(
        `${"a".repeat(64)}  base_1/tar_partitions/part_1.tar.lz4\n${"b".repeat(64)}  base_1_backup_stop_sentinel.json`,
      )
      .digest("hex");
    expect(one).toBe(expected);
  });

  it("changes with any file and refuses garbage or nothing", () => {
    expect(manifestChecksum([a.replace("aaaa", "aaab"), b], root)).not.toBe(manifestChecksum([a, b], root));
    expect(() => manifestChecksum(["not a sha line"], root)).toThrow();
    expect(() => manifestChecksum([], root)).toThrow(/no files/);
  });
});

describe("São Paulo day", () => {
  it("is the local calendar day, not UTC", () => {
    expect(localDay(new Date("2026-12-15T02:59:00Z"), "America/Sao_Paulo")).toBe("2026-12-14");
    expect(localDay(new Date("2026-12-15T03:00:00Z"), "America/Sao_Paulo")).toBe("2026-12-15");
  });
});

describe("WAL archiving health", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const base: ArchiverStatus = {
    archiveMode: "on",
    archivedCount: 10,
    lastArchivedWal: "00000001000000000000000A",
    lastArchivedAt: ago(60_000),
    failedCount: 0,
    lastFailedWal: null,
    lastFailedAt: null,
    waitingCount: 0,
    oldestWaitingAt: null,
  };

  it("is ok with nothing or a fresh file waiting", () => {
    expect(evaluateWal(base, now)).toEqual({ ok: true, lagSeconds: 0 });
    expect(evaluateWal({ ...base, waitingCount: 1, oldestWaitingAt: ago(90_000) }, now)).toEqual({
      ok: true,
      lagSeconds: 90,
    });
  });

  it("fails when archiving is off or a file waits longer than the limit", () => {
    expect(evaluateWal({ ...base, archiveMode: "off" }, now)).toMatchObject({
      ok: false,
      reason: "archiving_off",
    });
    const late = evaluateWal(
      {
        ...base,
        waitingCount: 3,
        oldestWaitingAt: ago(WAL_LAG_LIMIT_MS + 1000),
        failedCount: 7,
        lastFailedAt: ago(30_000),
        lastFailedWal: "00000001000000000000000B",
      },
      now,
    );
    expect(late).toMatchObject({ ok: false, reason: "waiting" });
    expect(late.ok ? "" : late.message).toMatch(/3 WAL file\(s\).*11:49 UTC.*00000001000000000000000B/);
  });

  it("without the waiting list, fails only when the last attempt failed and nothing went out for a while", () => {
    const blind = { ...base, waitingCount: null, oldestWaitingAt: null };
    // A failure that a later success already fixed.
    expect(evaluateWal({ ...blind, failedCount: 1, lastFailedAt: ago(120_000) }, now).ok).toBe(true);
    // Failing right now, but the last success is recent: give the retry a chance.
    expect(evaluateWal({ ...blind, lastFailedAt: ago(10_000), lastArchivedAt: ago(120_000) }, now).ok).toBe(
      true,
    );
    expect(
      evaluateWal({ ...blind, lastFailedAt: ago(10_000), lastArchivedAt: ago(WAL_LAG_LIMIT_MS + 1000) }, now),
    ).toMatchObject({ ok: false, reason: "failing" });
    expect(evaluateWal({ ...blind, lastFailedAt: ago(10_000), lastArchivedAt: null }, now)).toMatchObject({
      ok: false,
      reason: "failing",
    });
  });
});

describe("alert texts", () => {
  const alerts: BackupAlert[] = [
    {
      kind: "backup_failed",
      error: "x".repeat(1000),
      attempts: 4,
      lastOkAt: new Date("2026-12-14T06:01:00Z"),
    },
    { kind: "backup_overdue", running: true, lastOkAt: null },
    { kind: "wal_failing", detail: "2 WAL file(s) not archived" },
    { kind: "wal_recovered" },
    { kind: "offsite_failing", detail: "The request signature we calculated does not match" },
    { kind: "offsite_recovered" },
    { kind: "files_failed", detail: "Upload of jobs/j1/before/p1.webp failed", lastOkAt: null },
  ];

  it("exist in Russian and Portuguese, name the company, keep the error short and use São Paulo time", () => {
    for (const alert of alerts)
      for (const locale of ["ru", "pt-BR"] as const) {
        const text = alertText(alert, locale);
        expect(text.startsWith("Casa Prumo:")).toBe(true);
        expect(text.length).toBeLessThan(700);
      }
    expect(alertText(alerts[0], "ru")).toContain("14.12, 03:01");
    expect(alertText(alerts[0], "pt-BR")).toContain("14/12, 03:01");
    expect(alertText(alerts[1], "ru")).toContain("ещё идёт");
    expect(alertText(alerts[1], "pt-BR")).toContain("ainda nenhum");
  });
});

describe("failure reason of a command", () => {
  it("prefers WAL-G's last ERROR line, without its timestamp", () => {
    const out = [
      "INFO: 2026/12/15 20:43:13.823408 Calling pg_start_backup()",
      "ERROR: 2026/12/15 20:43:13.847968 stat /backups/pg: permission denied",
    ].join("\n");
    expect(failureReason(out)).toBe("ERROR: stat /backups/pg: permission denied");
    expect(failureReason("a\nb\nc\nd\n")).toBe("b | c | d");
    expect(failureReason("")).toBe("no output");
    expect(failureReason("y".repeat(2000))).toHaveLength(600);
  });
});

describe("backup jobs (BACKEND §5, §9)", () => {
  it("are registered on São Paulo schedules", () => {
    expect(jobs).toEqual(expect.arrayContaining([backupNightly, backupWalCheck, backupOverdueCheck]));
    expect(backupNightly.name).toBe("backup_nightly");
    expect(backupNightly.schedule).toBe("0 3 * * *");
    expect(backupWalCheck.schedule).toBe("*/5 * * * *");
    expect(backupWalCheck.retryLimit).toBe(0);
    expect(backupOverdueCheck.schedule).toBe("0 4 * * *");
    expect(jobs).toContain(backupOffsite);
    expect(backupOffsite.name).toBe("backup_offsite");
    expect(backupOffsite.schedule).toBe("*/5 * * * *");
    expect(backupOffsite.retryLimit).toBe(0);
    expect(jobs).toContain(backupVerify);
    expect(backupVerify.name).toBe("backup_verify");
    expect(backupVerify.schedule).toBe("40 3 * * *");
    expect(backupVerify.retryLimit).toBe(0);
    expect(jobs).toContain(backupRetention);
    expect(backupRetention.name).toBe("backup_retention");
    expect(backupRetention.schedule).toBe("52 3 * * *");
    expect(backupRetention.retryLimit).toBe(0);
    expect(jobs).toContain(backupFiles);
    expect(backupFiles.name).toBe("backup_files");
    expect(backupFiles.schedule).toBe("20 3 * * *");
    expect(backupFiles.retryLimit).toBe(0);
  });
});
