import { refreshMetricValues, snapshotMetricValues, type ValuesChange } from "@/server/metrics/values";
import type { JobDefinition } from "./types";

const log = (msg: string, change: ValuesChange) =>
  console.log(JSON.stringify({ level: "info", msg, ...change }));

/**
 * BACKEND §5 `metrics_refresh` (C-13): every 15 minutes writes today's and
 * yesterday's `metric_values`. No journal entry: they are counts of what the
 * journal already holds.
 */
export const metricsRefresh: JobDefinition = {
  name: "metrics_refresh",
  description: "Writes today's and yesterday's value of each metric per city and channel",
  schedule: "*/15 * * * *",
  // The next run is the retry.
  retryLimit: 0,
  timeoutSeconds: 240,
  async run({ db }) {
    const change = await refreshMetricValues(db);
    if (change.written + change.removed > 0) log("metric values refreshed", change);
  },
};

/**
 * BACKEND §5 `metrics_snapshot` (C-13): after `margin_recalc` (02:30) counts
 * every past day again, so a late refund, correction or ad spend reaches the
 * day it belongs to.
 */
export const metricsSnapshot: JobDefinition = {
  name: "metrics_snapshot",
  description: "Counts every past day of metric_values again and writes the ones that changed",
  schedule: "45 2 * * *",
  timeoutSeconds: 1800,
  async run({ db, signal }) {
    log("metric values of past days", await snapshotMetricValues(db, new Date(), signal));
  },
};
