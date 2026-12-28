import { auditChainCheck } from "./audit-chain-check";
import { booksCheck } from "./books-check";
import { auditDailyExport } from "./journal-file";
import {
  backupFiles,
  backupNightly,
  backupOffsite,
  backupOverdueCheck,
  backupRetention,
  backupVerify,
  backupWalCheck,
  restoreTest,
} from "./backups";
import { clientArchivesExpire } from "./client-archives-expire";
import { clientErasuresOffsite } from "./client-erasures-offsite";
import { clientFilesErase } from "./client-files";
import { jobsMissedCheck } from "./job-alerts";
import { marginRecalc } from "./margin";
import { metricEventsSync } from "./metric-events";
import { morningDigest } from "./morning-digest";
import { notificationDispatch } from "./notifications";
import { pixLateRefunds } from "./pix-late-refunds";
import { pixReconcile } from "./pix-reconcile";
import { reviewRequestDispatch } from "./review-requests";
import { sampleNoop } from "./sample-noop";
import { serverMetricsCollect, serverMetricsRollup } from "./server-metrics";
import { updaterDailyCheck, updaterSync } from "./updater";
import type { JobDefinition } from "./types";

/** Every job the worker runs. A new job is added here (BACKEND §5 lists the planned ones). */
export const jobs: readonly JobDefinition[] = [
  sampleNoop,
  auditChainCheck,
  auditDailyExport,
  backupNightly,
  backupWalCheck,
  backupOverdueCheck,
  backupOffsite,
  backupFiles,
  backupVerify,
  backupRetention,
  restoreTest,
  marginRecalc,
  booksCheck,
  pixReconcile,
  pixLateRefunds,
  notificationDispatch,
  reviewRequestDispatch,
  metricEventsSync,
  clientFilesErase,
  clientErasuresOffsite,
  clientArchivesExpire,
  morningDigest,
  serverMetricsCollect,
  serverMetricsRollup,
  updaterSync,
  updaterDailyCheck,
  jobsMissedCheck(() => jobs),
];

const JOB_NAME = /^[a-z][a-z0-9_]*$/;

/** Throws on a list the worker cannot run: bad or repeated names, bad retry or timeout values. */
export function assertValidJobs(list: readonly JobDefinition[]): void {
  const seen = new Set<string>();
  for (const job of list) {
    if (!JOB_NAME.test(job.name)) throw new Error(`Job name "${job.name}" must be snake_case`);
    if (seen.has(job.name)) throw new Error(`Job "${job.name}" is registered twice`);
    seen.add(job.name);
    if (job.retryLimit !== undefined && (!Number.isInteger(job.retryLimit) || job.retryLimit < 0))
      throw new Error(`Job "${job.name}": retryLimit must be a whole number, 0 or more`);
    if (job.retryDelaySeconds !== undefined && !(job.retryDelaySeconds >= 1))
      throw new Error(`Job "${job.name}": retryDelaySeconds must be 1 or more`);
    if (job.timeoutSeconds !== undefined && !(job.timeoutSeconds >= 1))
      throw new Error(`Job "${job.name}": timeoutSeconds must be 1 or more`);
    if (job.schedule !== undefined && job.schedule.trim().split(/\s+/).length !== 5)
      throw new Error(`Job "${job.name}": schedule must be a 5-field cron expression`);
  }
}
