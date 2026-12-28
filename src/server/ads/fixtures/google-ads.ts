/**
 * Answers in the shape Google's documentation shows for the token request and
 * for `customers/<id>/googleAds:search` (28/12/2026), with invented campaigns
 * and amounts. The real service replaces the UNVERIFIED parts at the
 * switch-on (docs/BACKEND.md §20.1).
 */
import type { AdsResponse } from "../transport";

export const GOOGLE_ENV = {
  GOOGLE_ADS_CLIENT_ID: "test-client.apps.googleusercontent.com",
  GOOGLE_ADS_CLIENT_SECRET: "test-client-secret",
  GOOGLE_ADS_REFRESH_TOKEN: "1//test-refresh-token",
  GOOGLE_ADS_CUSTOMER_ID: "123-456-7890",
};

export type GoogleRow = Record<string, unknown>;

export const micros = (reais: number): string => String(Math.round(reais * 1_000_000));

/** A campaign on one day; Google writes 64-bit numbers as text. */
export const googleRow = (
  id: string,
  name: string,
  date: string,
  costMicros: string,
  metrics: GoogleRow = {},
): GoogleRow => ({
  campaign: { resourceName: `customers/1234567890/campaigns/${id}`, id, name },
  metrics: { clicks: "8", costMicros, impressions: "200", ...metrics },
  segments: { date },
});

export const googleTotal = (date: string, costMicros: string): GoogleRow => ({
  customer: { resourceName: "customers/1234567890" },
  metrics: { costMicros },
  segments: { date },
});

export const googleToken = (): AdsResponse => ({
  status: 200,
  body: JSON.stringify({
    access_token: "ya29.test-access-token",
    expires_in: 3599,
    scope: "https://www.googleapis.com/auth/adwords",
    token_type: "Bearer",
  }),
});

/** One page; without rows Google leaves «results» out. */
export const googlePage = (results: readonly GoogleRow[], nextPageToken?: string): AdsResponse => ({
  status: 200,
  body: JSON.stringify({
    ...(results.length > 0 && { results }),
    ...(nextPageToken && { nextPageToken }),
    fieldMask: "segments.date",
  }),
});

export const googleAccount = (more: GoogleRow = {}): AdsResponse =>
  googlePage([
    {
      customer: {
        resourceName: "customers/1234567890",
        id: "1234567890",
        currencyCode: "BRL",
        timeZone: "America/Sao_Paulo",
        ...more,
      },
    },
  ]);

/**
 * A whole read: the token, the account, the campaigns on one page, the
 * account's days. The totals are the campaigns' own sums unless given.
 */
export function googleRead(rows: readonly GoogleRow[], totals?: readonly GoogleRow[]): AdsResponse[] {
  const sums = new Map<string, number>();
  for (const row of rows) {
    const { date } = row.segments as { date: string };
    const { costMicros } = row.metrics as { costMicros: string };
    sums.set(date, (sums.get(date) ?? 0) + Math.trunc(Number(costMicros) || 0));
  }
  const own = [...sums].map(([date, cost]) => googleTotal(date, String(cost)));
  return [googleToken(), googleAccount(), googlePage(rows), googlePage(totals ?? own)];
}

export const googleFailure = (
  status: number,
  kind: string,
  name: string,
  message = "Google's own words",
): AdsResponse => ({
  status,
  body: JSON.stringify({
    error: {
      code: status,
      message,
      status: "INVALID_ARGUMENT",
      details: [
        {
          "@type": "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure",
          errors: [{ errorCode: { [kind]: name }, message }],
          requestId: "test-request",
        },
      ],
    },
  }),
});
