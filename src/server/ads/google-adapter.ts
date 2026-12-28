/**
 * Google Ads through its REST API (C-23), over plain HTTPS: the client library
 * would bring gRPC for three questions a day. One run gets an access token,
 * then asks what the Meta adapter asks: the account's currency and time zone,
 * the spend by campaign and day, and the account's own total per day. Checked
 * against Google's documentation on 28/12/2026; what could not be verified
 * there is listed as UNVERIFIED in docs/BACKEND.md §20.1 and is checked once
 * at the switch-on.
 *
 * The secrets travel in the body of the token request and the access token in
 * the Authorization header, never in an address.
 */
import {
  campaignOf,
  checkAccount,
  collectDays,
  collectTotals,
  countOf,
  dayAsked,
  invalidAnswer,
  isObject,
  numeric,
  parseJson,
  type Json,
  type ReadRow,
} from "./answers";
import type { GoogleAdsConfig } from "./config";
import { AdsError } from "./errors";
import type { AdsTransport } from "./transport";
import type { AdsPlatform, AdsRange, AdsReport } from "./types";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_ADS_BASE_URL = "https://googleads.googleapis.com";
/** Released 14/10/2026; Google plans to switch it off in 11/2027: `VERSION_RETIRED`. */
export const GOOGLE_ADS_API_VERSION = "v26";
/** Google's pages have 10 000 rows, a hundred campaigns over 90 days; more than this is a loop. */
export const GOOGLE_MAX_PAGES = 10;

/**
 * Micros (millionths of a real, always whole) → centavos, half a centavo up.
 * Parts of a centavo are normal here, so they are rounded, once per campaign
 * and day. Null when it is not a whole number of micros.
 */
export function googleCents(value: unknown): number | null {
  const text = numeric(value) ?? "";
  return /^\d{1,15}$/.test(text) ? Math.round(Number(text) / 10_000) : null;
}

/** Google's own names of what is wrong, like USER_PERMISSION_DENIED; its sentences are dropped. */
function errorNames(error: Json): { kind: string; name: string }[] {
  const details = Array.isArray(error.details) ? error.details : [];
  return details
    .flatMap((d) => (isObject(d) && Array.isArray(d.errors) ? d.errors : []))
    .flatMap((e) => (isObject(e) && isObject(e.errorCode) ? Object.entries(e.errorCode) : []))
    .flatMap(([kind, name]) =>
      /^[a-zA-Z]{1,60}$/.test(kind) && typeof name === "string" && /^[A-Z_]{1,80}$/.test(name)
        ? [{ kind, name }]
        : [],
    );
}

/** The reasons of «Understand API errors» and «Common errors» of the Google Ads API. */
export function googleAdsError(status: number, body: unknown): AdsError {
  // Google's REST services wrap the error in «error»; the guide shows it without.
  const error = isObject(body) ? (isObject(body.error) ? body.error : body) : {};
  const names = errorNames(error);
  const what = `Google Ads answered ${status}${names.map(({ name }) => `, ${name}`).join("")}`;
  const has = (...kinds: string[]) => names.some(({ kind }) => kinds.includes(kind));
  // A version switched off long ago has no address any more: no answer in Google's own form.
  if (
    names.some(({ name }) => name === "UNSUPPORTED_VERSION") ||
    status === 501 ||
    (status === 404 && !isObject(body))
  )
    return new AdsError("VERSION_RETIRED", what);
  if (status === 429 || has("quotaError")) return new AdsError("RATE_LIMITED", what);
  if (status === 401 || status === 403 || has("authenticationError", "authorizationError"))
    return new AdsError("ACCESS_DENIED", what);
  if (status >= 500) return new AdsError("UNAVAILABLE", what);
  return new AdsError("REQUEST_REFUSED", what);
}

/** OAuth's own codes (RFC 6749 §5.2) that mean the keys are not good, or not any more. */
const BAD_KEYS = ["invalid_grant", "invalid_client", "unauthorized_client"];

export function googleTokenError(status: number, body: unknown): AdsError {
  const code = isObject(body) ? BAD_KEYS.find((c) => c === body.error) : undefined;
  const what = `Google's sign-in answered ${status}${code ? `, ${code}` : ""}`;
  if (code || status === 401 || status === 403) return new AdsError("ACCESS_DENIED", what);
  if (status === 429) return new AdsError("RATE_LIMITED", what);
  if (status >= 500) return new AdsError("UNAVAILABLE", what);
  return new AdsError("REQUEST_REFUSED", what);
}

const PLATFORM = "Google Ads";
const invalid = invalidAnswer(PLATFORM);

export class GoogleAdsAdapter implements AdsPlatform {
  readonly channel = "google_ads";
  readonly #config: GoogleAdsConfig;
  readonly #transport: AdsTransport;

  constructor(config: GoogleAdsConfig, transport: AdsTransport) {
    this.#config = config;
    this.#transport = transport;
  }

  async dailySpend(range: AdsRange, signal?: AbortSignal): Promise<AdsReport> {
    // Valid for about an hour; a read takes seconds, so it is asked for once and never kept.
    const token = await this.#accessToken(signal);
    const ask = (query: string) => this.#rows(token, query, signal);

    const [own] = await ask("SELECT customer.id, customer.currency_code, customer.time_zone FROM customer");
    const customer = part(own ?? {}, "customer");
    if (numeric(customer.id) !== this.#config.customerId) throw invalid("not the account that was asked for");
    checkAccount(PLATFORM, customer.currencyCode, customer.timeZone);

    const days = `segments.date BETWEEN '${range.from}' AND '${range.to}'`;
    // No filter by status: the API then gives removed campaigns too, unlike Google's own screen.
    const campaigns = await ask(
      "SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros, metrics.impressions, " +
        `metrics.clicks FROM campaign WHERE ${days}`,
    );
    const account = await ask(`SELECT segments.date, metrics.cost_micros FROM customer WHERE ${days}`);
    return {
      ...collectDays(campaigns.map((row) => readRow(row, range))),
      totals: collectTotals(
        account.map((row) => ({
          date: dayAsked(part(row, "segments").date, range, invalid),
          spendCents: googleCents(part(row, "metrics").costMicros),
        })),
        invalid,
      ),
    };
  }

  async #accessToken(signal?: AbortSignal): Promise<string> {
    const { clientId, clientSecret, refreshToken } = this.#config;
    const { status, body: text } = await this.#transport(
      {
        url: GOOGLE_TOKEN_URL,
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
        }).toString(),
      },
      signal,
    );
    const body = parseJson(text);
    if (status !== 200) throw googleTokenError(status, body);
    const token = isObject(body) ? body.access_token : null;
    if (typeof token !== "string" || !/^[\x21-\x7e]+$/.test(token)) throw invalid("no access token");
    return token;
  }

  /** Every page of one question in Google's query language. */
  async #rows(token: string, query: string, signal?: AbortSignal): Promise<Json[]> {
    const rows: Json[] = [];
    const seen = new Set<string>();
    let pageToken: string | null = null;
    for (let page = 1; ; page += 1) {
      if (page > GOOGLE_MAX_PAGES) throw invalid(`more than ${GOOGLE_MAX_PAGES} pages`);
      const { status, body: text } = await this.#transport(
        {
          url: `${GOOGLE_ADS_BASE_URL}/${GOOGLE_ADS_API_VERSION}/customers/${this.#config.customerId}/googleAds:search`,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ query, ...(pageToken && { pageToken }) }),
        },
        signal,
      );
      const body = parseJson(text);
      if (status !== 200 || (isObject(body) && body.error !== undefined)) throw googleAdsError(status, body);
      if (!isObject(body)) throw invalid("not a JSON object");
      // No rows: Google's JSON leaves an empty list out. That the account itself answered is checked first.
      const results = body.results ?? [];
      if (!Array.isArray(results) || !results.every(isObject)) throw invalid("no list of rows");
      rows.push(...results);
      const next = body.nextPageToken ?? "";
      if (next === "") return rows;
      if (typeof next !== "string" || seen.has(next)) throw invalid("the next page has no new token");
      seen.add(next);
      pageToken = next;
    }
  }
}

/** One resource of a row: {campaign: {…}, segments: {…}, metrics: {…}}. */
function part(row: Json, name: string): Json {
  const value = row[name];
  return isObject(value) ? value : {};
}

/**
 * As with Meta: a row that does not say whose it is or which day makes the
 * whole answer unusable; one whose figures cannot be read is named by
 * `collectDays`. A cost left out is not taken for zero. Google has no figure
 * for conversations: its «conversions» count whatever goals the account has.
 */
function readRow(row: Json, range: AdsRange): ReadRow {
  const campaign = part(row, "campaign");
  const metrics = part(row, "metrics");
  return {
    ...campaignOf(campaign.id, campaign.name, invalid),
    date: dayAsked(part(row, "segments").date, range, invalid),
    spendCents: googleCents(metrics.costMicros),
    impressions: countOf(metrics.impressions),
    clicks: countOf(metrics.clicks),
    conversations: null,
  };
}
