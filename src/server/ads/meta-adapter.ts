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
import { isCalendarDay } from "@/features/finance/opening-cash";
import { MAX_SPEND_COUNT } from "@/features/marketing/ad-spend";
import { cutText } from "@/server/audit/mask";
import type { MetaAdsConfig } from "./config";
import { AdsError } from "./errors";
import type { AdsTransport } from "./transport";
import type { AdsDay, AdsPlatform, AdsRange, AdsReport } from "./types";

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
const TIME_ZONE = "America/Sao_Paulo";
/** «Messaging conversations started»: WhatsApp, Instagram Direct or Messenger. */
const CONVERSATION = "onsite_conversion.messaging_conversation_started_7d";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Meta writes figures as text ("12.34"), in some examples as a number. */
const numeric = (value: unknown): string | null =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : null;

/** "35.5" → 3550. Null when it is not a plain amount or has parts of a centavo. */
export function metaCents(value: unknown): number | null {
  const match = /^(\d{1,12})(?:\.(\d{1,2})0*)?$/.exec(numeric(value) ?? "");
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

/** Left out → null (not known); undefined when it is there and is not a whole number. */
function metaCount(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  const text = numeric(value) ?? "";
  if (!/^\d{1,10}$/.test(text)) return undefined;
  return Number(text) <= MAX_SPEND_COUNT ? Number(text) : undefined;
}

function conversationsOf(actions: unknown): number | null | undefined {
  if (actions === undefined || actions === null) return null;
  if (!Array.isArray(actions)) return undefined;
  const found = actions.filter((a) => isObject(a) && a.action_type === CONVERSATION);
  return found.length > 1 ? undefined : metaCount((found[0] as Json | undefined)?.value);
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

const invalid = (what: string) => new AdsError("RESPONSE_INVALID", `Meta's answer: ${what}`);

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
    checkAccount(await this.#get("", { fields: "currency,timezone_name" }, signal));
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
    return { ...readRows(campaigns, range), totals: readTotals(account, range) };
  }

  /** Every page of one question to Insights. */
  async #rows(question: Record<string, string>, signal?: AbortSignal): Promise<unknown[]> {
    const rows: unknown[] = [];
    const cursors = new Set<string>();
    let after: string | null = null;
    for (let page = 1; ; page += 1) {
      if (page > META_MAX_PAGES) throw invalid(`more than ${META_MAX_PAGES} pages`);
      const body = await this.#get("/insights", { ...question, ...(after ? { after } : {}) }, signal);
      if (!Array.isArray(body.data)) throw invalid("no list of rows");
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
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      if (status === 200) throw invalid("not JSON");
    }
    if (status !== 200 || (isObject(body) && body.error !== undefined)) throw metaError(status, body);
    if (!isObject(body)) throw invalid("not an object");
    return body;
  }
}

const notInReais = () => new AdsError("CURRENCY", "The Meta ad account is not in BRL");

/** Before anything else: figures in another currency, or cut into other days, are of no use. */
function checkAccount({ currency, timezone_name: zone }: Json): void {
  if (typeof currency !== "string" || typeof zone !== "string")
    throw invalid("the account without its currency or time zone");
  if (currency !== "BRL") throw notInReais();
  if (zone !== TIME_ZONE) throw new AdsError("TIME_ZONE", `The Meta ad account is not in ${TIME_ZONE}`);
}

/** The one day of a row, which must be in reais; anything else makes the whole answer unusable. */
function dayOf(row: Json, range: AdsRange): string {
  const date = row.date_start;
  if (typeof date !== "string" || !isCalendarDay(date) || row.date_stop !== date)
    throw invalid("a row that is not one day");
  if (date < range.from || date > range.to) throw invalid("a day that was not asked for");
  if (typeof row.account_currency !== "string") throw invalid("a row without its currency");
  if (row.account_currency !== "BRL") throw notInReais();
  return date;
}

/** The account's spend per day. With one missing the campaigns could not be compared, so it refuses the answer. */
function readTotals(rows: readonly unknown[], range: AdsRange): AdsReport["totals"] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (!isObject(row)) throw invalid("a row that is not an object");
    const date = dayOf(row, range);
    const spendCents = metaCents(row.spend);
    if (spendCents === null || (totals.has(date) && totals.get(date) !== spendCents))
      throw invalid("a total of the account that cannot be read");
    totals.set(date, spendCents);
  }
  return [...totals].map(([date, spendCents]) => ({ date, spendCents }));
}

/**
 * Money is not guessed: a row that does not say whose it is, which day, or in
 * which currency makes the whole answer unusable; a row whose figures cannot
 * be read is named, so only its campaign-day is left as it was.
 */
function readRows(rows: readonly unknown[], range: AdsRange): Omit<AdsReport, "totals"> {
  const days = new Map<string, AdsDay>();
  const unreadable = new Map<string, AdsReport["unreadable"][number]>();
  for (const row of rows) {
    if (!isObject(row)) throw invalid("a row that is not an object");
    const externalId = numeric(row.campaign_id) ?? "";
    if (!/^\d{1,30}$/.test(externalId)) throw invalid("a row without its campaign");
    const date = dayOf(row, range);
    const name = typeof row.campaign_name === "string" ? cutText(row.campaign_name, 400) : "";
    const key = `${externalId} ${date}`;
    const spendCents = metaCents(row.spend);
    const impressions = metaCount(row.impressions);
    const clicks = metaCount(row.inline_link_clicks);
    const conversations = conversationsOf(row.actions);
    const day =
      spendCents === null || impressions === undefined || clicks === undefined || conversations === undefined
        ? null
        : { externalId, name, date, spendCents, impressions, clicks, conversations };
    // The same row on two pages counts once; two different rows of one day are not added up blindly.
    const twin = days.get(key);
    if (day && (!twin || JSON.stringify(twin) === JSON.stringify(day))) days.set(key, day);
    else unreadable.set(key, { externalId, name, date });
  }
  for (const key of unreadable.keys()) days.delete(key);
  return { days: [...days.values()], unreadable: [...unreadable.values()] };
}
