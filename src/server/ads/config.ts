/**
 * Which ad platforms the panel reads by itself (C-20, C-23). The META_* and
 * the GOOGLE_ADS_* variables decide, each for its own platform, as INTER_* do
 * for Pix:
 * - all four empty → not connected: nothing is imported and spend is typed or
 *   comes from a CSV (C-04). There are no stand-in figures: an invented amount
 *   in `ad_spend_daily` would be a wrong CAC. Tests put recorded answers
 *   behind the same adapters;
 * - all four set → Meta's Marketing API, or the Google Ads API;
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

/**
 * No developer token: since 09/2026 Google takes the access from the Cloud
 * project of the client id, ignores the token, and will refuse it later.
 */
export const GOOGLE_ADS_CONNECTION_VARS = [
  "GOOGLE_ADS_CLIENT_ID",
  "GOOGLE_ADS_CLIENT_SECRET",
  "GOOGLE_ADS_REFRESH_TOKEN",
  "GOOGLE_ADS_CUSTOMER_ID",
] as const;

export interface GoogleAdsConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** Ten digits, without hyphens. */
  customerId: string;
}

export type Env = Record<string, string | undefined>;

/** The variables' values, or null while none is set; an error names variables, never values. */
export function connection<Name extends string>(
  platform: string,
  names: readonly Name[],
  env: Env,
): Record<Name, string> | null {
  const values = Object.fromEntries(names.map((name) => [name, (env[name] ?? "").trim()])) as Record<
    Name,
    string
  >;
  const missing = names.filter((name) => !values[name]);
  if (missing.length === names.length) return null;
  if (missing.length > 0)
    throw new AdsError(
      "CONFIG_INVALID",
      `${platform} is half configured: set or empty ${missing.join(", ")}`,
    );
  return values;
}

/** A line break or a space is a copying mistake, and would not go into a header. */
function checkOneWord<Name extends string>(values: Record<Name, string>, names: readonly Name[]): void {
  for (const name of names)
    if (!/^[\x21-\x7e]+$/.test(values[name]))
      throw new AdsError("CONFIG_INVALID", `${name} holds a space or another odd character`);
}

/** The Meta settings, or null while none is set. */
export function readMetaAdsConfig(env: Env = process.env): MetaAdsConfig | null {
  const values = connection("Meta Ads", META_CONNECTION_VARS, env);
  if (!values) return null;
  const accountId = values.META_AD_ACCOUNT_ID.replace(/^act_/, "");
  if (!/^\d{1,30}$/.test(accountId))
    throw new AdsError("CONFIG_INVALID", "META_AD_ACCOUNT_ID must be the ad account's number");
  checkOneWord(values, ["META_ACCESS_TOKEN"]);
  return { accessToken: values.META_ACCESS_TOKEN, appSecret: values.META_APP_SECRET, accountId };
}

/** The Google Ads settings, or null while none is set. */
export function readGoogleAdsConfig(env: Env = process.env): GoogleAdsConfig | null {
  const values = connection("Google Ads", GOOGLE_ADS_CONNECTION_VARS, env);
  if (!values) return null;
  const customerId = values.GOOGLE_ADS_CUSTOMER_ID.replace(/-/g, "");
  if (!/^\d{10}$/.test(customerId))
    throw new AdsError("CONFIG_INVALID", "GOOGLE_ADS_CUSTOMER_ID must be the account's 10 digits");
  checkOneWord(values, ["GOOGLE_ADS_CLIENT_ID", "GOOGLE_ADS_CLIENT_SECRET", "GOOGLE_ADS_REFRESH_TOKEN"]);
  return {
    clientId: values.GOOGLE_ADS_CLIENT_ID,
    clientSecret: values.GOOGLE_ADS_CLIENT_SECRET,
    refreshToken: values.GOOGLE_ADS_REFRESH_TOKEN,
    customerId,
  };
}
