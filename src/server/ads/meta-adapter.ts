/**
 * Meta Ads through the Marketing API's Insights (C-20). One run asks three
 * things: the account's currency and time zone, the spend by campaign and day,
 * and the account's own total per day, because Meta lists no deleted campaign
 * while the total still counts it. Checked against Meta's documentation
 * on 28/12/2026; what could not be verified there is listed as UNVERIFIED in
 * docs/BACKEND.md §20.1 and is checked once at the switch-on.
 *
 * The token travels in the Authorization header, never in the address, and
 * Meta's ready-made «next» address (which may carry the token) is not
 * followed: the next page is asked for with its cursor.
 */
import { createHmac } from "node:crypto";
import {
  campaignOf,
  checkAccount,
  collectDays,
  collectTotals,
  countOf,
  dayAsked,
  invalidAnswer,
  isObject,
  notInReais,
  numeric,
  parseJson,
  type Json,
  type ReadRow,
} from "./answers";
import type { MetaAdsConfig } from "./config";
import { AdsError } from "./errors";
import type { AdsTransport } from "./transport";
import type { AdsPlatform, AdsRange, AdsReport } from "./types";

export const META_BASE_URL = "https://graph.facebook.com";
/** Released 29/07/2026. A Marketing API version is retired after about a year: `VERSION_RETIRED`. */
export const META_API_VERSION = "v26.0";
export const META_PAGE_SIZE = 500;
/** Ten campaigns over 90 days are two pages; more than this is a loop. */
export const META_MAX_PAGES = 40;
export const META_FIELDS = [
  "account_currency",
  "campaign_id",
  "campaign_name",
  "date_start",
  "date_stop",
  "spend",
  "impressions",
  "inline_link_clicks",
  "actions",
] as const;
/**
 * Without a filter Meta leaves archived campaigns out of a list by campaign.
 * Deleted ones are not asked for: the account's total shows what they spent.
 */
const CAMPAIGN_FILTER = JSON.stringify([
  {
    field: "campaign.effective_status",
    operator: "IN",
    value: ["ACTIVE", "PAUSED", "ARCHIVED", "IN_PROCESS", "WITH_ISSUES"],
  },
]);
/** «Messaging conversations started»: WhatsApp, Instagram Direct or Messenger. */
const CONVERSATION = "onsite_conversion.messaging_conversation_started_7d";

/** "35.5" → 3550. Null when it is not a plain amount or has parts of a centavo. */
export function metaCents(value: unknown): number | null {
  const match = /^(\d{1,12})(?:\.(\d{1,2})0*)?$/.exec(numeric(value) ?? "");
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

function conversationsOf(actions: unknown): number | null | undefined {
  if (actions === undefined || actions === null) return null;
  if (!Array.isArray(actions)) return undefined;
  const found = actions.filter((a) => isObject(a) && a.action_type === CONVERSATION);
  return found.length > 1 ? undefined : countOf((found[0] as Json | undefined)?.value);
}

const RATE_LIMIT_CODES = new Set([4, 17, 32, 341, 613]);

/** Meta's error codes (Graph API «Handle errors», Insights reference); its own words are dropped. */
export function metaError(status: number, body: unknown): AdsError {
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const code = typeof error.code === "number" ? error.code : null;
  const subcode = typeof error.error_subcode === "number" ? error.error_subcode : null;
  const what = `Meta answered ${status}${code === null ? "" : `, error ${code}${subcode === null ? "" : `/${subcode}`}`}`;
  if (code === 190 || code === 102 || code === 10 || (code !== null && code >= 200 && code <= 299))
    return new AdsError("ACCESS_DENIED", what);
  if (code === 2635) return new AdsError("VERSION_RETIRED", what);
  if (status === 429 || (code !== null && (RATE_LIMIT_CODES.has(code) || (code >= 80_000 && code <= 80_099))))
    return new AdsError("RATE_LIMITED", what);
  if (status >= 500 || code === 1 || code === 2) return new AdsError("UNAVAILABLE", what);
  return new AdsError("REQUEST_REFUSED", what);
}

const PLATFORM = "Meta";
const invalid = invalidAnswer(PLATFORM);

export class MetaAdsAdapter implements AdsPlatform {
  readonly channel = "meta";
  readonly #config: MetaAdsConfig;
  readonly #transport: AdsTransport;
  readonly #now: () => Date;

  constructor(config: MetaAdsConfig, transport: AdsTransport, now: () => Date = () => new Date()) {
    this.#config = config;
    this.#transport = transport;
    this.#now = now;
  }

  async dailySpend(range: AdsRange, signal?: AbortSignal): Promise<AdsReport> {
    const own = await this.#get("", { fields: "currency,timezone_name" }, signal);
    checkAccount(PLATFORM, own.currency, own.timezone_name);
    const days = {
      time_increment: "1",
      time_range: JSON.stringify({ since: range.from, until: range.to }),
      limit: String(META_PAGE_SIZE),
    };
    const campaigns = await this.#rows(
      {
        ...days,
        level: "campaign",
        fields: META_FIELDS.join(","),
        filtering: CAMPAIGN_FILTER,
        use_unified_attribution_setting: "true",
      },
      signal,
    );
    const account = await this.#rows(
      { ...days, level: "account", fields: "account_currency,date_start,date_stop,spend" },
      signal,
    );
    return {
      ...collectDays(campaigns.map((row) => readRow(row, range))),
      totals: collectTotals(
        account.map((row) => ({ date: dayOf(row, range), spendCents: metaCents(row.spend) })),
        invalid,
      ),
    };
  }

  /** Every page of one question to Insights. */
  async #rows(question: Record<string, string>, signal?: AbortSignal): Promise<Json[]> {
    const rows: Json[] = [];
    const cursors = new Set<string>();
    let after: string | null = null;
    for (let page = 1; ; page += 1) {
      if (page > META_MAX_PAGES) throw invalid(`more than ${META_MAX_PAGES} pages`);
      const body = await this.#get("/insights", { ...question, ...(after ? { after } : {}) }, signal);
      if (!Array.isArray(body.data)) throw invalid("no list of rows");
      if (!body.data.every(isObject)) throw invalid("a row that is not an object");
      rows.push(...body.data);
      const paging = isObject(body.paging) ? body.paging : {};
      // A page may be short or empty and still have a next one: only «next» tells.
      if (paging.next === undefined || paging.next === null) return rows;
      after =
        isObject(paging.cursors) && typeof paging.cursors.after === "string" ? paging.cursors.after : null;
      if (!after || cursors.has(after)) throw invalid("the next page has no new cursor");
      cursors.add(after);
    }
  }

  /** One GET of the ad account («act_…») or of an edge of it. */
  async #get(edge: string, question: Record<string, string>, signal?: AbortSignal): Promise<Json> {
    const { accountId, accessToken, appSecret } = this.#config;
    // Meta's timed proof (valid 5 minutes): a token without the app's secret is of no use.
    const time = Math.floor(this.#now().getTime() / 1000);
    const query = new URLSearchParams({
      ...question,
      appsecret_proof: createHmac("sha256", appSecret).update(`${accessToken}|${time}`).digest("hex"),
      appsecret_time: String(time),
    });
    const { status, body: text } = await this.#transport(
      {
        url: `${META_BASE_URL}/${META_API_VERSION}/act_${accountId}${edge}?${query}`,
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      },
      signal,
    );
    const body = parseJson(text);
    if (status !== 200 || (isObject(body) && body.error !== undefined)) throw metaError(status, body);
    if (!isObject(body)) throw invalid("not a JSON object");
    return body;
  }
}

/** The one day of a row, which must be in reais; anything else makes the whole answer unusable. */
function dayOf(row: Json, range: AdsRange): string {
  const date = dayAsked(row.date_start, range, invalid);
  if (row.date_stop !== date) throw invalid("a row that is not one day");
  if (typeof row.account_currency !== "string") throw invalid("a row without its currency");
  if (row.account_currency !== "BRL") throw notInReais(PLATFORM);
  return date;
}

/**
 * Money is not guessed: a row that does not say whose it is, which day, or in
 * which currency makes the whole answer unusable; one whose figures cannot be
 * read is named by `collectDays`.
 */
const readRow = (row: Json, range: AdsRange): ReadRow => ({
  ...campaignOf(row.campaign_id, row.campaign_name, invalid),
  date: dayOf(row, range),
  spendCents: metaCents(row.spend),
  impressions: countOf(row.impressions),
  clicks: countOf(row.inline_link_clicks),
  conversations: conversationsOf(row.actions),
});
