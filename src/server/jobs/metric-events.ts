import { setRowScope, systemScope } from "@/server/access/rows";
import { syncFunnelEvents } from "@/server/metrics/events";
import type { JobDefinition } from "./types";

/**
 * BACKEND §20.1 `metric_events_sync` (B-34): every 5 minutes writes the funnel
 * steps the data shows that `metric_events` still lacks: paid orders and
 * repeat orders (at `paid_at`), orders that reached a job or a payment without
 * a board move, and every lead and order made before B-34. Idempotent (one
 * event per lead or order and stage); writes no journal entry, as events are
 * counts of steps the journal already holds.
 */
export const metricEventsSync: JobDefinition = {
  name: "metric_events_sync",
  description: "Writes the funnel steps of leads and orders that the metric event stream still lacks",
  schedule: "*/5 * * * *",
  // The next run is the retry.
  retryLimit: 0,
  timeoutSeconds: 240,
  async run({ db }) {
    const { added } = await db.transaction(async (tx) => {
      await setRowScope(tx, systemScope);
      return syncFunnelEvents(tx);
    });
    if (Object.keys(added).length > 0)
      console.log(JSON.stringify({ level: "info", msg: "funnel events added", added }));
  },
};
