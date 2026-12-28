import { afterEach, describe, expect, it, vi } from "vitest";
import { readGoogleAdsConfig } from "./config";
import { AdsError } from "./errors";
import {
  GOOGLE_ENV,
  googleAccount,
  googleFailure,
  googlePage,
  googleRead,
  googleRow,
  googleToken,
  googleTotal,
  micros,
} from "./fixtures/google-ads";
import { recorded } from "./fixtures/recorded";
import { googleCents, GoogleAdsAdapter } from "./google-adapter";
import { httpsSend, type AdsResponse } from "./transport";

const RANGE = { from: "2026-12-11", to: "2027-01-14" };
const SECRETS = /test-client-secret|test-refresh-token|test-access-token/;

const read = (...answers: AdsResponse[]) => {
  const { transport, asked } = recorded(...answers);
  return {
    report: new GoogleAdsAdapter(readGoogleAdsConfig(GOOGLE_ENV)!, transport).dailySpend(RANGE),
    asked,
  };
};
const failure = async (...answers: AdsResponse[]): Promise<AdsError> => {
  try {
    await read(...answers).report;
  } catch (error) {
    if (error instanceof AdsError) return error;
    throw error;
  }
  throw new Error("the read went well");
};
const row = (cost = micros(35.5), metrics = {}) => googleRow("701", "GA02 TV", "2027-01-14", cost, metrics);

describe("Google Ads settings (C-23)", () => {
  it("is off with no variable, on with four, and names the missing ones of a half", () => {
    expect(readGoogleAdsConfig({})).toBeNull();
    // A developer token of before 09/2026 is not asked for and connects nothing.
    expect(readGoogleAdsConfig({ GOOGLE_ADS_DEVELOPER_TOKEN: "old" })).toBeNull();
    expect(readGoogleAdsConfig(GOOGLE_ENV)).toEqual({
      clientId: "test-client.apps.googleusercontent.com",
      clientSecret: "test-client-secret",
      refreshToken: "1//test-refresh-token",
      customerId: "1234567890",
    });
    expect(() => readGoogleAdsConfig({ ...GOOGLE_ENV, GOOGLE_ADS_REFRESH_TOKEN: " " })).toThrow(
      /GOOGLE_ADS_REFRESH_TOKEN$/,
    );
    for (const env of [
      { ...GOOGLE_ENV, GOOGLE_ADS_CUSTOMER_ID: "12-odd" },
      { ...GOOGLE_ENV, GOOGLE_ADS_CLIENT_SECRET: "two words" },
    ])
      try {
        readGoogleAdsConfig(env);
        expect.unreachable();
      } catch (error) {
        expect(error).toMatchObject({ code: "CONFIG_INVALID" });
        expect((error as Error).message).not.toMatch(/12-odd|two words/);
      }
  });
});

describe("Google Ads reports (C-23)", () => {
  it("signs in, then asks for the account, each campaign and day, and the account's days", async () => {
    const { report, asked } = read(...googleRead([row()]));
    expect(await report).toEqual({
      days: [
        {
          externalId: "701",
          name: "GA02 TV",
          date: "2027-01-14",
          spendCents: 3550,
          impressions: 200,
          clicks: 8,
          conversations: null,
        },
      ],
      unreadable: [],
      totals: [{ date: "2027-01-14", spendCents: 3550 }],
    });
    const [token, ...questions] = asked;
    expect(token!.url).toBe("https://oauth2.googleapis.com/token");
    expect(Object.fromEntries(new URLSearchParams(token!.body))).toEqual({
      grant_type: "refresh_token",
      client_id: "test-client.apps.googleusercontent.com",
      client_secret: "test-client-secret",
      refresh_token: "1//test-refresh-token",
    });
    expect(questions).toHaveLength(3);
    for (const { url, headers, body } of questions) {
      expect(url).toBe("https://googleads.googleapis.com/v26/customers/1234567890/googleAds:search");
      expect(headers.Authorization).toBe("Bearer ya29.test-access-token");
      expect(Object.keys(headers)).not.toContain("developer-token");
      expect(body).not.toMatch(SECRETS);
    }
    expect(token!.url).not.toMatch(SECRETS);
    const [account, campaigns, totals] = questions.map(
      ({ body }) => (JSON.parse(body!) as { query: string }).query,
    ) as [string, string, string];
    expect(account).toBe("SELECT customer.id, customer.currency_code, customer.time_zone FROM customer");
    expect(campaigns).toMatch(
      /^SELECT campaign\.id, .*metrics\.cost_micros.* FROM campaign WHERE segments\.date BETWEEN '2026-12-11' AND '2027-01-14'$/,
    );
    expect(totals).toMatch(
      /^SELECT segments\.date, metrics\.cost_micros FROM customer WHERE segments\.date BETWEEN '2026-12-11' AND '2027-01-14'$/,
    );
    // The API leaves a removed campaign out only when it is asked to.
    expect(campaigns + totals).not.toMatch(/status/);
  });

  it("reads every page by its token, an empty one too", async () => {
    const { report, asked } = read(
      googleToken(),
      googleAccount(),
      googlePage([row()], "P1"),
      googlePage([], "P2"),
      googlePage([googleRow("702", "Marca", "2027-01-13", micros(10))]),
      googlePage([googleTotal("2027-01-14", micros(35.5))], "P1"),
      googlePage([googleTotal("2027-01-13", micros(10))]),
    );
    expect((await report).days.map((d) => [d.externalId, d.spendCents])).toEqual([
      ["701", 3550],
      ["702", 1000],
    ]);
    expect((await report).totals).toHaveLength(2);
    expect(asked.slice(1).map(({ body }) => (JSON.parse(body!) as { pageToken?: string }).pageToken)).toEqual(
      [undefined, undefined, "P1", "P2", undefined, "P1"],
    );
  });

  it("takes an account without delivery as no days, not as an error", async () => {
    expect(await read(...googleRead([])).report).toEqual({ days: [], unreadable: [], totals: [] });
  });

  it("gives nothing when a later page or the account's total fails, or the pages go round", async () => {
    const start = [googleToken(), googleAccount()];
    const down = googleFailure(503, "internalError", "TRANSIENT_ERROR");
    expect((await failure(...start, googlePage([row()], "P1"), down)).code).toBe("UNAVAILABLE");
    expect((await failure(...start, googlePage([row()], "P1"), googlePage([], "P1"))).code).toBe(
      "RESPONSE_INVALID",
    );
    expect((await failure(...start, googlePage([row()]), down)).code).toBe("UNAVAILABLE");
    for (const totals of [
      [googleTotal("2027-01-14", "1.5")],
      [googleTotal("2027-01-14", micros(1)), googleTotal("2027-01-14", micros(2))],
      [googleTotal("2027-01-15", micros(1))],
    ])
      expect((await failure(...googleRead([row()], totals))).code).toBe("RESPONSE_INVALID");
  });

  it("tells the reasons apart and keeps none of Google's sentences or our keys", async () => {
    const said = "Bad test-client-secret 1//test-refresh-token ya29.test-access-token";
    const cases = [
      [401, "authenticationError", "OAUTH_TOKEN_INVALID", "ACCESS_DENIED"],
      [403, "authorizationError", "USER_PERMISSION_DENIED", "ACCESS_DENIED"],
      [403, "authorizationError", "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION", "ACCESS_DENIED"],
      [429, "quotaError", "RESOURCE_EXHAUSTED", "RATE_LIMITED"],
      [400, "requestError", "UNSUPPORTED_VERSION", "VERSION_RETIRED"],
      [500, "internalError", "INTERNAL_ERROR", "UNAVAILABLE"],
      [400, "queryError", "UNRECOGNIZED_FIELD", "REQUEST_REFUSED"],
    ] as const;
    for (const [status, kind, name, expected] of cases) {
      const error = await failure(googleToken(), googleFailure(status, kind, name, said));
      expect(error.code, name).toBe(expected);
      expect(error.message).toBe(`Google Ads answered ${status}, ${name}`);
    }
    // The guide shows the same error without the outer «error».
    const { error: bare } = JSON.parse(googleFailure(400, "requestError", "UNSUPPORTED_VERSION").body) as {
      error: object;
    };
    expect((await failure(googleToken(), { status: 400, body: JSON.stringify(bare) })).code).toBe(
      "VERSION_RETIRED",
    );
    // A name that is not one of Google's constants is not kept either.
    const odd = googleFailure(400, "requestError", "ya29.test-access-token");
    expect((await failure(googleToken(), odd)).message).toBe("Google Ads answered 400");

    const signIn = (status: number, error: string) =>
      failure({ status, body: JSON.stringify({ error, error_description: said }) });
    for (const [status, code, expected] of [
      [400, "invalid_grant", "ACCESS_DENIED"],
      [401, "invalid_client", "ACCESS_DENIED"],
      [400, "invalid_request", "REQUEST_REFUSED"],
      [503, "temporarily_unavailable", "UNAVAILABLE"],
    ] as const) {
      const error = await signIn(status, code);
      expect(error.code, code).toBe(expected);
      expect(error.message).not.toMatch(SECRETS);
    }

    expect((await failure({ status: 200, body: "{}" })).code).toBe("RESPONSE_INVALID");
    expect((await failure(googleToken(), { status: 404, body: "<html>" })).code).toBe("VERSION_RETIRED");
    expect((await failure(googleToken(), { status: 502, body: "<html>" })).code).toBe("UNAVAILABLE");
    expect((await failure(googleToken(), { status: 200, body: "<html>" })).code).toBe("RESPONSE_INVALID");
    // An empty object would be «no spend»: the account itself has to answer first.
    expect((await failure(googleToken(), { status: 200, body: "{}" })).code).toBe("RESPONSE_INVALID");
  });

  it("refuses another account, currency or time zone, and a row that does not say whose or when", async () => {
    const own = (more: object) => failure(googleToken(), googleAccount({ ...more }));
    expect((await own({ currencyCode: "USD" })).code).toBe("CURRENCY");
    expect((await own({ timeZone: "Asia/Ho_Chi_Minh" })).code).toBe("TIME_ZONE");
    expect((await own({ timeZone: undefined })).code).toBe("RESPONSE_INVALID");
    expect((await own({ id: "9999999999" })).code).toBe("RESPONSE_INVALID");
    for (const broken of [
      { ...row(), campaign: undefined },
      { ...row(), segments: { date: "2027-01-15" } },
      { ...row(), segments: { date: "14/01/2027" } },
    ])
      expect((await failure(googleToken(), googleAccount(), googlePage([broken]), googlePage([]))).code).toBe(
        "RESPONSE_INVALID",
      );
  });

  it("names a day whose figures cannot be read, and takes a left-out count as not known", async () => {
    const at = (date: string, cost: unknown, metrics = {}) =>
      googleRow("701", "GA02", date, cost as string, metrics);
    const { report } = read(
      ...googleRead([
        at("2027-01-09", undefined),
        at("2027-01-10", "1.5"),
        at("2027-01-11", micros(1), { impressions: "many" }),
        at("2027-01-12", micros(1), { impressions: undefined, clicks: undefined }),
        // The same row on two pages counts once; two different ones cannot both be right.
        at("2027-01-13", micros(1)),
        at("2027-01-13", micros(1)),
        at("2027-01-14", micros(1)),
        at("2027-01-14", micros(2)),
      ]),
    );
    const { days, unreadable } = await report;
    expect(unreadable.map((d) => d.date).sort()).toEqual([
      "2027-01-09",
      "2027-01-10",
      "2027-01-11",
      "2027-01-14",
    ]);
    expect(days.map((d) => [d.date, d.spendCents, d.impressions, d.clicks])).toEqual([
      ["2027-01-12", 100, null, null],
      ["2027-01-13", 100, 200, 8],
    ]);
  });

  it("rounds micros to a centavo once, half a centavo up", () => {
    expect(["0", "4999", "5000", "33239999", "33235000", 12_340_000].map(googleCents)).toEqual([
      0, 0, 1, 3324, 3324, 1234,
    ]);
    // The most the panel takes for a day, and far above it.
    expect(googleCents("100000000000")).toBe(10_000_000);
    expect(googleCents("999999999994999")).toBe(99_999_999_999);
    expect(["", "1.5", "-1", "1e6", "R$ 1", null, undefined, {}].map(googleCents)).toEqual(
      Array(8).fill(null),
    );
  });
});

describe("the ad platforms' transport with a body", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("posts it, refuses redirects, and keeps no word of a network error", async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      if (calls.length > 1) throw new Error("connect failed: test-access-token");
      return new Response("{}", { status: 200 });
    });
    const request = { url: "https://oauth2.googleapis.com/token", headers: {}, body: "a=b" };
    expect(await httpsSend(request)).toEqual({ status: 200, body: "{}" });
    expect(calls[0]![1]).toMatchObject({ method: "POST", body: "a=b", redirect: "error" });
    await expect(httpsSend({ url: request.url, headers: {} })).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: "The ad platform did not answer",
    });
    expect(calls[1]![1].method).toBeUndefined();
  });
});
