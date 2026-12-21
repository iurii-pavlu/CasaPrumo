import { readHost } from "@/server/server-health/host";
import { collectServerMetrics, rollupServerMetrics } from "@/server/server-health/metrics";
import type { JobDefinition } from "./types";

/**
 * BACKEND §19 `server_metrics_collect` (B-44a): every minute the host's and the
 * database's numbers go to `server_metrics`, and the owner gets an urgent
 * message when disk, memory or processor run short.
 */
export const serverMetricsCollect: JobDefinition = {
  name: "server_metrics_collect",
  description: "Stores the server's health numbers every minute and alerts the owner on a shortage",
  schedule: "* * * * *",
  // The next minute's run is the retry.
  retryLimit: 0,
  timeoutSeconds: 50,
  async run({ db }) {
    const { row, alerts } = await collectServerMetrics(db, await readHost());
    if (alerts.length > 0)
      console.warn(JSON.stringify({ level: "warn", msg: "server health alert", alerts, ts: row.ts }));
  },
};

/** BACKEND §19 `server_metrics_rollup` (B-44a): hourly averages, 30 days of minutes, a year of hours. */
export const serverMetricsRollup: JobDefinition = {
  name: "server_metrics_rollup",
  description: "Averages the server's health numbers by the hour and removes the old ones",
  schedule: "5 * * * *",
  retryLimit: 2,
  timeoutSeconds: 300,
  async run({ db }) {
    const result = await rollupServerMetrics(db);
    console.log(JSON.stringify({ level: "info", msg: "server metrics rollup", ...result }));
  },
};
