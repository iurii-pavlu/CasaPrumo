/**
 * Google Analytics 4 through its Data API v1beta (C-24), over plain HTTPS: the
 * client library would bring gRPC for one question a day. One run signs in as
 * the service account, then asks four small reports in one request: visits and
 * presses of the WhatsApp button per day, and the part of both that came from
 * AI assistants. Checked against Google's documentation on 28/12/2026; what
 * could not be verified there is listed as UNVERIFIED in docs/BACKEND.md §20.1.
 *
 * Only `date` is ever asked for as a dimension, so no address, source, device
 * or visitor reaches the panel: the filter by source runs at Google.
 */
import { sign } from "node:crypto";
import { dayAsked, invalidAnswer, isObject, parseJson, type Json } from "@/server/ads/answers";
import { AdsError } from "@/server/ads/errors";
import { GOOGLE_TOKEN_URL, googleAccessToken } from "@/server/ads/google-token";
import type { AdsTransport } from "@/server/ads/transport";
import type { Ga4Config } from "./config";
import type { DailyCount, SiteAnalytics, TrafficRange, TrafficReport } from "./types";

export const GA4_BASE_URL = "https://analyticsdata.googleapis.com/v1beta";
const SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const TIME_ZONE = "America/Sao_Paulo";

/** The event the site's WhatsApp button sends (docs/UTM.md §4). */
export const WHATSAPP_EVENT = "whatsapp_click";

/**
 * The assistants of docs/BACKEND.md §22.2. Google's own channel «AI Assistant»
 * alone is not enough: its list changes and has missed Perplexity and Claude.
 */
export const AI_SOURCES = [
  "chatgpt.com",
  "gemini.google.com",
  "perplexity.ai",
  "copilot.microsoft.com",
  "claude.ai",
] as const;

const equals = (fieldName: string, value: string) => ({
  filter: { fieldName, stringFilter: { matchType: "EXACT", value } },
});
const fromAi = {
  orGroup: {
    expressions: [
      {
        filter: {
          fieldName: "sessionSource",
          // The whole source, with or without a subdomain: «notclaude.ai» is another site.
          stringFilter: {
            matchType: "FULL_REGEXP",
            value: `(.*\\.)?(${AI_SOURCES.map((s) => s.replaceAll(".", "\\.")).join("|")})`,
          },
        },
      },
      equals("sessionDefaultChannelGroup", "AI Assistant"),
    ],
  },
};
const pressed = equals("eventName", WHATSAPP_EVENT);

/** The four reports, in the order they are asked for and answered. */
const QUESTIONS: readonly { figure: keyof TrafficReport; metric: string; filter?: Json }[] = [
  { figure: "sessions", metric: "sessions" },
  { figure: "whatsappClicks", metric: "eventCount", filter: pressed },
  { figure: "aiSessions", metric: "sessions", filter: fromAi },
  {
    figure: "aiWhatsappClicks",
    metric: "eventCount",
    filter: { andGroup: { expressions: [pressed, fromAi] } },
  },
];

const PLATFORM = "Google Analytics";
const invalid = invalidAnswer(PLATFORM);

/** The codes of the Data API's page «API errors»; Google's sentences are dropped. */
export function ga4Error(status: number, body: unknown): AdsError {
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const name =
    typeof error.status === "string" && /^[A-Z_]{1,60}$/.test(error.status) ? `, ${error.status}` : "";
  const what = `${PLATFORM} answered ${status}${name}`;
  if (status === 401 || status === 403) return new AdsError("ACCESS_DENIED", what);
  if (status === 429) return new AdsError("RATE_LIMITED", what);
  if (status >= 500) return new AdsError("UNAVAILABLE", what);
  // An address that is gone answers without Google's JSON.
  if (status === 404 && !isObject(body)) return new AdsError("VERSION_RETIRED", what);
  return new AdsError("REQUEST_REFUSED", what);
}

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export class Ga4Adapter implements SiteAnalytics {
  readonly #config: Ga4Config;
  readonly #transport: AdsTransport;
  readonly #now: () => number;

  constructor(config: Ga4Config, transport: AdsTransport, now: () => number = Date.now) {
    this.#config = config;
    this.#transport = transport;
    this.#now = now;
  }

  async dailyTraffic(range: TrafficRange, signal?: AbortSignal): Promise<TrafficReport> {
    const token = await googleAccessToken(
      PLATFORM,
      this.#transport,
      { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: this.#assertion() },
      signal,
    );
    const { status, body: text } = await this.#transport(
      {
        url: `${GA4_BASE_URL}/properties/${this.#config.propertyId}:batchRunReports`,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          requests: QUESTIONS.map(({ metric, filter }) => ({
            dateRanges: [{ startDate: range.from, endDate: range.to }],
            dimensions: [{ name: "date" }],
            metrics: [{ name: metric }],
            ...(filter && { dimensionFilter: filter }),
          })),
        }),
      },
      signal,
    );
    const body = parseJson(text);
    if (status !== 200 || (isObject(body) && body.error !== undefined)) throw ga4Error(status, body);
    const reports = isObject(body) ? body.reports : null;
    if (!Array.isArray(reports) || reports.length !== QUESTIONS.length || !reports.every(isObject))
      throw invalid("not one report per question");
    // Every report is read before any figure is used: one that cannot be read refuses them all.
    return Object.fromEntries(
      QUESTIONS.map(({ figure, metric }, i) => [figure, readReport(reports[i] as Json, metric, range)]),
    ) as unknown as TrafficReport;
  }

  /** The service account's signed request for a token, good for ten minutes. */
  #assertion(): string {
    const { clientEmail, privateKey } = this.#config;
    const iat = Math.floor(this.#now() / 1000);
    const claims = { iss: clientEmail, scope: SCOPE, aud: GOOGLE_TOKEN_URL, iat, exp: iat + 600 };
    const signed = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url(claims)}`;
    return `${signed}.${sign("sha256", Buffer.from(signed), privateKey).toString("base64url")}`;
  }
}

/** The names of a report's columns. */
const headers = (value: unknown): unknown[] =>
  Array.isArray(value) ? value.map((h) => (isObject(h) ? h.name : null)) : [];

/** The only value of a row's `dimensionValues` or `metricValues`. */
function only(value: unknown): string | null {
  const [cell] = Array.isArray(value) && value.length === 1 ? (value as unknown[]) : [];
  return isObject(cell) && typeof cell.value === "string" ? cell.value : null;
}

function readReport(report: Json, metric: string, range: TrafficRange): DailyCount {
  const metadata = isObject(report.metadata) ? report.metadata : {};
  if (typeof metadata.timeZone !== "string") throw invalid("a report without its time zone");
  if (metadata.timeZone !== TIME_ZONE)
    throw new AdsError("TIME_ZONE", `The ${PLATFORM} property is not in ${TIME_ZONE}`);
  // An estimate, or a report cut short, is not a count of the day.
  const isCut = (list: unknown) => Array.isArray(list) && list.length > 0;
  if (isCut(metadata.samplingMetadatas) || isCut(metadata.dataTruncationReasons))
    throw invalid("a report from a part of the data");

  // Google leaves empty lists and zeros out of its JSON.
  const rows = report.rows ?? [];
  if (!Array.isArray(rows) || !rows.every(isObject) || (report.rowCount ?? 0) !== rows.length)
    throw invalid("not all rows");
  const [day, ...moreDimensions] = headers(report.dimensionHeaders);
  const [count, ...moreMetrics] = headers(report.metricHeaders);
  if (
    rows.length > 0 &&
    (day !== "date" || count !== metric || moreDimensions.length + moreMetrics.length > 0)
  )
    throw invalid("other columns than were asked for");

  const days = new Map<string, number>();
  for (const row of rows) {
    const date = only(row.dimensionValues)?.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
    const asked = dayAsked(date, range, invalid);
    const value = only(row.metricValues) ?? "";
    if (!/^\d{1,9}$/.test(value) || days.has(asked)) throw invalid("a day that cannot be read");
    days.set(asked, Number(value));
  }
  return {
    days,
    hidden: metadata.subjectToThresholding === true || metadata.dataLossFromOtherRow === true,
  };
}
