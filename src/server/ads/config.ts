/**
 * Which ad platforms the panel reads by itself (C-20). The META_* variables
 * decide, as INTER_* do for Pix:
 * - all four empty → not connected: nothing is imported and spend is typed or
 *   comes from a CSV (C-04). There are no stand-in figures: an invented amount
 *   in `ad_spend_daily` would be a wrong CAC. Tests put recorded answers
 *   behind the same adapter;
 * - all four set → Meta's Marketing API;
 * - some set, some empty → `CONFIG_INVALID`, naming the empty ones. The job
 *   fails and the screen says so; the app itself keeps running.
 */
import { AdsError } from "./errors";

export const META_CONNECTION_VARS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_ACCESS_TOKEN",
  "META_AD_ACCOUNT_ID",
] as const;

export interface MetaAdsConfig {
  accessToken: string;
  appSecret: string;
  /** Digits, without «act_». */
  accountId: string;
}

type Env = Record<string, string | undefined>;

/** The Meta settings, or null while none is set; an error names variables, never values. */
export function readMetaAdsConfig(env: Env = process.env): MetaAdsConfig | null {
  const value = (name: string) => (env[name] ?? "").trim();
  const missing = META_CONNECTION_VARS.filter((name) => !value(name));
  if (missing.length === META_CONNECTION_VARS.length) return null;
  if (missing.length > 0)
    throw new AdsError("CONFIG_INVALID", `Meta Ads is half configured: set or empty ${missing.join(", ")}`);
  const accountId = value("META_AD_ACCOUNT_ID").replace(/^act_/, "");
  if (!/^\d{1,30}$/.test(accountId))
    throw new AdsError("CONFIG_INVALID", "META_AD_ACCOUNT_ID must be the ad account's number");
  const accessToken = value("META_ACCESS_TOKEN");
  // A line break or a space would not go into a header.
  if (!/^[\x21-\x7e]+$/.test(accessToken))
    throw new AdsError("CONFIG_INVALID", "META_ACCESS_TOKEN holds a space or another odd character");
  return { accessToken, appSecret: value("META_APP_SECRET"), accountId };
}
