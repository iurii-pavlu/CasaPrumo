import { TRAFFIC_REREAD_DAYS } from "@/features/marketing/site-traffic";
import { httpsSend } from "@/server/ads/transport";
import { readGa4Config } from "@/server/analytics/config";
import { Ga4Adapter } from "@/server/analytics/ga4-adapter";
import type { SiteAnalytics } from "@/server/analytics/types";
import { noteTrafficDisconnected, noteTrafficError, syncWebTraffic } from "@/server/marketing/web-traffic";
import type { JobDefinition } from "./types";

/** The analytics as GA4_* sets them; null while not connected. */
type Connect = () => SiteAnalytics | null;

const connected: Connect = () => {
  const config = readGa4Config();
  return config && new Ga4Adapter(config, httpsSend);
};

/** Builds the job with the given reader (tests put recorded answers behind it). */
export function ga4SyncJob(connect: Connect = connected): JobDefinition {
  return {
    name: "ga4_sync",
    description: `Reads yesterday's site visits and the ${TRAFFIC_REREAD_DAYS - 1} days before it from Google Analytics`,
    schedule: "15 6 * * *",
    // As the ad spend jobs: a rate limit or a short outage passes in about an hour.
    retryLimit: 3,
    retryDelaySeconds: 600,
    timeoutSeconds: 600,
    async run({ db, signal }) {
      let analytics: SiteAnalytics | null;
      try {
        analytics = connect();
      } catch (error) {
        await noteTrafficError(db, error);
        throw error;
      }
      if (!analytics) {
        console.log(
          JSON.stringify({ level: "info", msg: "web traffic sync: Google Analytics is not connected" }),
        );
        await noteTrafficDisconnected(db);
        return;
      }
      const result = await syncWebTraffic(db, analytics, { signal });
      const level = result.leftOut > 0 ? "warn" : "info";
      console[level === "warn" ? "warn" : "log"](
        JSON.stringify({ level, msg: "web traffic sync", ...result }),
      );
    },
  };
}

/** BACKEND §5 `ga4_sync` (C-24). */
export const ga4Sync = ga4SyncJob();
