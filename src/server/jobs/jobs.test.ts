import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { adsSpendSync, googleAdsSpendSync } from "./ads-spend";
import { auditChainCheck } from "./audit-chain-check";
import { restoreTest, restoreTestJob } from "./backups";
import { notificationDispatch } from "./notifications";
import { pixLateRefunds } from "./pix-late-refunds";
import { pixReconcile } from "./pix-reconcile";
import { assertValidJobs, jobs } from "./registry";
import { errorText } from "./runner";
import { sampleNoop } from "./sample-noop";
import { JOB_DEFAULTS, type JobDefinition } from "./types";
import { ga4Sync } from "./web-traffic";
import { queueOptions } from "./worker";

const job = (overrides: Partial<JobDefinition>): JobDefinition => ({
  name: "some_job",
  description: "test",
  async run() {},
  ...overrides,
});

describe("job registry (B-07)", () => {
  it("is valid and has the hourly sample job", () => {
    expect(() => assertValidJobs(jobs)).not.toThrow();
    expect(jobs).toContain(sampleNoop);
    expect(sampleNoop.schedule).toBe("0 * * * *");
  });

  it("has the nightly journal check at 00:20 (BACKEND §5)", () => {
    expect(jobs).toContain(auditChainCheck);
    expect(auditChainCheck.name).toBe("audit_chain_check");
    expect(auditChainCheck.schedule).toBe("20 0 * * *");
  });

  it("has the Pix reconcile every 15 minutes (BACKEND §5)", () => {
    expect(jobs).toContain(pixReconcile);
    expect(pixReconcile.name).toBe("inter_pix_reconcile");
    expect(pixReconcile.schedule).toBe("*/15 * * * *");
  });

  it("has the late refunds read nightly at 02:10, before the books check (S1d-3)", () => {
    expect(jobs).toContain(pixLateRefunds);
    expect(pixLateRefunds.name).toBe("inter_pix_late_refunds");
    expect(pixLateRefunds.schedule).toBe("10 2 * * *");
  });

  it("reads ad spend from 06:00, each platform in its own job with retries (BACKEND §5, C-20, C-23)", () => {
    expect(jobs).toContain(adsSpendSync);
    expect(jobs).toContain(googleAdsSpendSync);
    expect([adsSpendSync, googleAdsSpendSync].map((j) => [j.name, j.schedule, j.retryLimit])).toEqual([
      ["ads_spend_sync", "0 6 * * *", 3],
      ["google_ads_spend_sync", "5 6 * * *", 3],
    ]);
  });

  it("reads the site's visits at 06:15, with retries (BACKEND §5, C-24)", () => {
    expect(jobs).toContain(ga4Sync);
    expect([ga4Sync.name, ga4Sync.schedule, ga4Sync.retryLimit]).toEqual(["ga4_sync", "15 6 * * *", 3]);
  });

  it("has the notification dispatch every minute, not retried (BACKEND §5, B-32a)", () => {
    expect(jobs).toContain(notificationDispatch);
    expect(notificationDispatch.schedule).toBe("* * * * *");
    expect(notificationDispatch.retryLimit).toBe(0);
  });

  it("has the restore test on Sundays at 04:00, running on the first Sunday only (BACKEND §5, B-37a)", async () => {
    expect(jobs).toContain(restoreTest);
    expect(restoreTest.name).toBe("restore_test");
    expect(restoreTest.schedule).toBe("0 4 * * 0");
    expect(restoreTest.retryLimit).toBe(0);
    const calls: string[] = [];
    const driver = {
      target: "local",
      prefix: "/backups/pg",
      listBaseAt: async () => {
        calls.push("list");
        return [];
      },
      restoreSnapshot: async () => ({ output: "{}", replayedWal: 0 }),
    };
    // 2026-12-13 is the second Sunday: nothing runs, nothing touches the database.
    const second = restoreTestJob({ restoreDriver: driver, now: () => new Date("2026-12-13T07:00:00Z") });
    await second.run({ db: null as never, signal: new AbortController().signal } as never);
    expect(calls).toEqual([]);
  });

  it("refuses bad names, duplicates, bad retries, timeouts and schedules", () => {
    expect(() => assertValidJobs([job({ name: "Bad-Name" })])).toThrow(/snake_case/);
    expect(() => assertValidJobs([job({}), job({})])).toThrow(/twice/);
    expect(() => assertValidJobs([job({ retryLimit: -1 })])).toThrow(/retryLimit/);
    expect(() => assertValidJobs([job({ retryLimit: 1.5 })])).toThrow(/retryLimit/);
    expect(() => assertValidJobs([job({ retryDelaySeconds: 0 })])).toThrow(/retryDelaySeconds/);
    expect(() => assertValidJobs([job({ timeoutSeconds: 0 })])).toThrow(/timeoutSeconds/);
    expect(() => assertValidJobs([job({ schedule: "every hour" })])).toThrow(/cron/);
    expect(() => assertValidJobs([job({ schedule: "*/15 * * * *", retryLimit: 0 })])).not.toThrow();
  });
});

describe("queue options", () => {
  it("default to 3 retries with exponential backoff (BACKEND §5)", () => {
    expect(queueOptions(job({}))).toEqual({
      retryLimit: 3,
      retryDelay: JOB_DEFAULTS.retryDelaySeconds,
      retryBackoff: true,
      retryDelayMax: JOB_DEFAULTS.retryDelayMaxSeconds,
      expireInSeconds: JOB_DEFAULTS.timeoutSeconds,
    });
  });

  it("take a job's own values", () => {
    expect(queueOptions(job({ retryLimit: 5, retryDelaySeconds: 10, timeoutSeconds: 60 }))).toMatchObject({
      retryLimit: 5,
      retryDelay: 10,
      expireInSeconds: 60,
    });
  });
});

describe("errorText", () => {
  it("keeps the message only and cuts long ones", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText("plain")).toBe("plain");
    const long = errorText(new Error("x".repeat(5000)));
    expect(long).toHaveLength(1000);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("worker start (B-19b)", () => {
  // `npm run worker` runs src/ with Node's type stripping, not the bundler vitest uses: syntax
  // it refuses (a constructor parameter property, an enum) would stop every job, backups
  // included, while every other check stays green. Load the registry the way plain Node does.
  it("loads every job module with plain Node", () => {
    const out = execFileSync(
      process.execPath,
      [
        "--import",
        "./scripts/ts-paths.mts",
        "--input-type=module",
        "-e",
        "const { jobs } = await import('@/server/jobs/registry'); console.log(jobs.length);",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    expect(Number(out.trim())).toBe(jobs.length);
  }, 30_000);
});
