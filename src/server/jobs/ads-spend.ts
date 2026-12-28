import { SPEND_REREAD_DAYS, type CsvChannel } from "@/features/marketing/ad-spend";
import { readGoogleAdsConfig, readMetaAdsConfig } from "@/server/ads/config";
import { AdsError } from "@/server/ads/errors";
import { GoogleAdsAdapter } from "@/server/ads/google-adapter";
import { MetaAdsAdapter } from "@/server/ads/meta-adapter";
import { httpsSend } from "@/server/ads/transport";
import type { AdsPlatform } from "@/server/ads/types";
import { noteDisconnected, noteSyncError, syncAdSpend } from "@/server/marketing/ad-sync";
import type { JobDefinition } from "./types";

/** The platform as its variables set it; null while it is not connected. */
type Connect = () => AdsPlatform | null;

const connectedMeta: Connect = () => {
  const config = readMetaAdsConfig();
  return config && new MetaAdsAdapter(config, httpsSend);
};
const connectedGoogle: Connect = () => {
  const config = readGoogleAdsConfig();
  return config && new GoogleAdsAdapter(config, httpsSend);
};

/** One job a platform, so a failure of one neither stops nor repeats the read of the other. */
function spendJob(
  { name, channel, title, schedule }: { name: string; channel: CsvChannel; title: string; schedule: string },
  connect: Connect,
): JobDefinition {
  return {
    name,
    description: `Reads yesterday's ad spend and the ${SPEND_REREAD_DAYS[channel] - 1} days before it from ${title}`,
    schedule,
    // 10 to about 70 minutes: enough for a rate limit or a short outage to pass.
    retryLimit: 3,
    retryDelaySeconds: 600,
    timeoutSeconds: 600,
    async run({ db, signal }) {
      let platform: AdsPlatform | null;
      try {
        platform = connect();
      } catch (error) {
        await noteSyncError(db, channel, error instanceof AdsError ? error.code : "INTERNAL");
        throw error;
      }
      if (!platform) {
        console.log(JSON.stringify({ level: "info", msg: `ad spend sync: ${title} is not connected` }));
        await noteDisconnected(db, channel);
        return;
      }
      const result = await syncAdSpend(db, platform, { signal });
      const level =
        result.leftOut + result.missingCents + result.extraCents + result.unlinked > 0 ? "warn" : "info";
      console[level === "warn" ? "warn" : "log"](
        JSON.stringify({ level, msg: "ad spend sync", platform: channel, ...result }),
      );
    },
  };
}

/** Builds the Meta job with the given reader (tests put recorded answers behind it). */
export const adsSpendSyncJob = (connect: Connect = connectedMeta): JobDefinition =>
  spendJob({ name: "ads_spend_sync", channel: "meta", title: "Meta Ads", schedule: "0 6 * * *" }, connect);

/** The same for Google Ads (C-23), five minutes later. */
export const googleAdsSpendSyncJob = (connect: Connect = connectedGoogle): JobDefinition =>
  spendJob(
    { name: "google_ads_spend_sync", channel: "google_ads", title: "Google Ads", schedule: "5 6 * * *" },
    connect,
  );

/** BACKEND §5 `ads_spend_sync` (C-20) and `google_ads_spend_sync` (C-23). */
export const adsSpendSync = adsSpendSyncJob();
export const googleAdsSpendSync = googleAdsSpendSyncJob();
