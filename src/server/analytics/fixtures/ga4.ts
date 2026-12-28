/**
 * Answers in the shape Google's documentation shows for the token request and
 * for `properties/<id>:batchRunReports` (28/12/2026), with invented counts.
 * The real service replaces the UNVERIFIED parts at the switch-on
 * (docs/BACKEND.md §20.1). The key is made anew at every run: none is in the
 * repository, not even a useless one.
 */
import { generateKeyPairSync } from "node:crypto";
import type { AdsResponse } from "@/server/ads/transport";
import { readGa4Config, type Ga4Config } from "../config";

export const GA4_ENV = {
  GA4_PROPERTY_ID: "123456789",
  GA4_SERVICE_ACCOUNT_KEY_PATH: "/etc/casaprumo/ga4-test.json",
};
export const GA4_EMAIL = "painel@projeto-teste.iam.gserviceaccount.example";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const ga4PublicKey = keys.publicKey;
export const ga4KeyFile = (more: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: "service_account",
    client_email: GA4_EMAIL,
    private_key: keys.privateKey.export({ type: "pkcs8", format: "pem" }),
    // Never followed: the address of the sign-in is the panel's own constant.
    token_uri: "https://elsewhere.example/token",
    ...more,
  });
export const ga4Config = (): Ga4Config => readGa4Config(GA4_ENV, () => ga4KeyFile())!;

export const ga4Token = (): AdsResponse => ({
  status: 200,
  body: JSON.stringify({ access_token: "ya29.test-access-token", expires_in: 3599, token_type: "Bearer" }),
});

/** Day ("2027-01-14") → count; a day that is not named has no row, as at Google. */
export type Counts = Record<string, number>;

export function ga4Report(metric: string, counts: Counts, metadata: Record<string, unknown> = {}) {
  const rows = Object.entries(counts).map(([date, count]) => ({
    dimensionValues: [{ value: date.replaceAll("-", "") }],
    metricValues: [{ value: String(count) }],
  }));
  return {
    dimensionHeaders: [{ name: "date" }],
    metricHeaders: [{ name: metric, type: "TYPE_INTEGER" }],
    // Google leaves an empty list and a zero out.
    ...(rows.length > 0 && { rows, rowCount: rows.length }),
    metadata: { currencyCode: "BRL", timeZone: "America/Sao_Paulo", ...metadata },
    kind: "analyticsData#runReport",
  };
}

export const ga4Batch = (reports: readonly unknown[]): AdsResponse => ({
  status: 200,
  body: JSON.stringify({ reports, kind: "analyticsData#batchRunReports" }),
});

/** A whole read: the token, then visits, presses, and the assistants' part of both. */
export const ga4Read = (
  sessions: Counts,
  clicks: Counts = {},
  ai: Counts = {},
  aiClicks: Counts = {},
  metadata: Record<string, unknown> = {},
): AdsResponse[] => [
  ga4Token(),
  ga4Batch([
    ga4Report("sessions", sessions, metadata),
    ga4Report("eventCount", clicks, metadata),
    ga4Report("sessions", ai, metadata),
    ga4Report("eventCount", aiClicks, metadata),
  ]),
];

export const ga4Failure = (status: number, name: string, message = "Google's own words"): AdsResponse => ({
  status,
  body: JSON.stringify({ error: { code: status, message, status: name } }),
});
