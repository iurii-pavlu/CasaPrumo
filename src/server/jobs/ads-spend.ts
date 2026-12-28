import { readMetaAdsConfig } from "@/server/ads/config";
import { AdsError } from "@/server/ads/errors";
import { MetaAdsAdapter } from "@/server/ads/meta-adapter";
import { httpsGet } from "@/server/ads/transport";
import type { AdsPlatform } from "@/server/ads/types";
import { noteDisconnected, noteSyncError, syncAdSpend } from "@/server/marketing/ad-sync";
import type { JobDefinition } from "./types";

/** Meta Ads as the META_* variables set it; null while it is not connected. */
const connectedMeta = (): AdsPlatform | null => {
  const config = readMetaAdsConfig();
  return config && new MetaAdsAdapter(config, httpsGet);
};

/** Builds the job with the given Meta reader (tests put recorded answers behind it). */
export function adsSpendSyncJob(meta: () => AdsPlatform | null = connectedMeta): JobDefinition {
  return {
    name: "ads_spend_sync",
    description: "Reads yesterday's ad spend and the 27 days before it from Meta Ads",
    schedule: "0 6 * * *",
    // 10 to about 70 minutes: enough for a rate limit or a short outage to pass.
    retryLimit: 3,
    retryDelaySeconds: 600,
    timeoutSeconds: 600,
    async run({ db, signal }) {
      let platform: AdsPlatform | null;
      try {
        platform = meta();
      } catch (error) {
        await noteSyncError(db, "meta", error instanceof AdsError ? error.code : "INTERNAL");
        throw error;
      }
      if (!platform) {
        console.log(JSON.stringify({ level: "info", msg: "ad spend sync: Meta Ads is not connected" }));
        await noteDisconnected(db, "meta");
        return;
      }
      const result = await syncAdSpend(db, platform, { signal });
      const level =
        result.leftOut + result.missingCents + result.extraCents + result.unlinked > 0 ? "warn" : "info";
      console[level === "warn" ? "warn" : "log"](
        JSON.stringify({ level, msg: "ad spend sync", platform: platform.channel, ...result }),
      );
    },
  };
}

/** BACKEND §5 `ads_spend_sync` (C-20; Google Ads joins with C-23). */
export const adsSpendSync = adsSpendSyncJob();
