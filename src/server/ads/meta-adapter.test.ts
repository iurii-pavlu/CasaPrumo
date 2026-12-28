import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readMetaAdsConfig } from "./config";
import { AdsError } from "./errors";
import {
  META_ENV,
  metaAccount,
  metaFailure,
  metaPage,
  metaRead,
  metaRow,
  metaTotal,
} from "./fixtures/meta-insights";
import { recorded } from "./fixtures/recorded";
import { metaCents, MetaAdsAdapter } from "./meta-adapter";
import { httpsSend, type AdsResponse } from "./transport";

const NOW = new Date("2027-01-15T09:00:00Z");
const RANGE = { from: "2026-12-18", to: "2027-01-14" };

const read = (...answers: AdsResponse[]) => {
  const { transport, asked } = recorded(...answers);
  const adapter = new MetaAdsAdapter(readMetaAdsConfig(META_ENV)!, transport, () => NOW);
  return { report: adapter.dailySpend(RANGE), asked };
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
const row = (more = {}) => metaRow("601", "IG05 Cortinas", "2027-01-14", "35.5", more);

describe("Meta Ads settings (C-20)", () => {
  it("is off with no variable, on with all, and names the missing ones of a half", () => {
    expect(readMetaAdsConfig({})).toBeNull();
    expect(readMetaAdsConfig(META_ENV)).toEqual({
      accessToken: "test-access-token",
      appSecret: "test-app-secret",
      accountId: "2000000000000002",
    });
    expect(() => readMetaAdsConfig({ ...META_ENV, META_APP_SECRET: " " })).toThrow(/META_APP_SECRET$/);
    for (const env of [
      { ...META_ENV, META_AD_ACCOUNT_ID: "act_x" },
      { ...META_ENV, META_ACCESS_TOKEN: "two words" },
    ])
      try {
        readMetaAdsConfig(env);
        expect.unreachable();
      } catch (error) {
        expect(error).toMatchObject({ code: "CONFIG_INVALID" });
        expect((error as Error).message).not.toMatch(/act_x|two words/);
      }
  });
});

describe("Meta Ads Insights (C-20)", () => {
  it("asks for each campaign and day, with the token in the header only and a timed proof", async () => {
    const { report, asked } = read(...metaRead([row()]));
    expect(await report).toEqual({
      days: [
        {
          externalId: "601",
          name: "IG05 Cortinas",
          date: "2027-01-14",
          spendCents: 3550,
          impressions: 1000,
          clicks: 20,
          conversations: 3,
        },
      ],
      unreadable: [],
      totals: [{ date: "2027-01-14", spendCents: 3550 }],
    });
    expect(asked).toHaveLength(3);
    const [account, url, total] = asked.map((r) => new URL(r.url)) as [URL, URL, URL];
    expect(account.pathname).toBe("/v26.0/act_2000000000000002");
    expect(account.searchParams.get("fields")).toBe("currency,timezone_name");
    expect(url.origin + url.pathname).toBe("https://graph.facebook.com/v26.0/act_2000000000000002/insights");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      level: "campaign",
      time_increment: "1",
      time_range: '{"since":"2026-12-18","until":"2027-01-14"}',
      appsecret_time: "1800003600",
      appsecret_proof: createHmac("sha256", "test-app-secret")
        .update("test-access-token|1800003600")
        .digest("hex"),
    });
    // Without the filter Meta leaves archived campaigns out; the account's total must have none.
    expect(url.searchParams.get("filtering")).toContain('"ARCHIVED"');
    expect(total.searchParams.get("level")).toBe("account");
    expect(total.searchParams.get("time_range")).toBe(url.searchParams.get("time_range"));
    expect(total.searchParams.get("filtering")).toBeNull();
    for (const request of asked) {
      expect(request.headers.Authorization).toBe("Bearer test-access-token");
      expect(request.url).not.toMatch(/test-access-token|test-app-secret|access_token/);
    }
  });

  it("reads every page by its cursor, an empty one too, and never follows Meta's ready address", async () => {
    const { report, asked } = read(
      metaAccount(),
      metaPage([row()], "C1"),
      metaPage([], "C2"),
      metaPage([metaRow("602", "Marca", "2027-01-13", "10")]),
      metaPage([metaTotal("2027-01-14", "35.5")], "C1"),
      metaPage([metaTotal("2027-01-13", "10")]),
    );
    expect((await report).days.map((d) => [d.externalId, d.spendCents])).toEqual([
      ["601", 3550],
      ["602", 1000],
    ]);
    expect(asked.map((r) => new URL(r.url).searchParams.get("after"))).toEqual([
      null,
      null,
      "C1",
      "C2",
      null,
      "C1",
    ]);
    expect((await report).totals).toHaveLength(2);
    expect(asked.every((r) => !r.url.includes("access_token"))).toBe(true);
  });

  it("gives nothing when a later page fails or the pages go round", async () => {
    const first = [metaAccount(), metaPage([row()], "C1")];
    expect((await failure(...first, metaFailure(500, 2))).code).toBe("UNAVAILABLE");
    expect((await failure(...first, metaPage([], "C1"))).code).toBe("RESPONSE_INVALID");
    // Nor when the account's total cannot be had: the campaigns could not be compared with it.
    expect((await failure(metaAccount(), metaPage([row()]), metaFailure(500, 2))).code).toBe("UNAVAILABLE");
    for (const totals of [
      [metaTotal("2027-01-14", "1,5")],
      [metaTotal("2027-01-14", "1"), metaTotal("2027-01-14", "2")],
      [metaTotal("2027-01-15", "1")],
    ])
      expect((await failure(...metaRead([row()], totals))).code).toBe("RESPONSE_INVALID");
  });

  it("tells the reasons apart and keeps none of Meta's words, which may hold the token", async () => {
    const cases = [
      [400, 190, "ACCESS_DENIED"],
      [403, 200, "ACCESS_DENIED"],
      [403, 10, "ACCESS_DENIED"],
      [400, 17, "RATE_LIMITED"],
      [400, 80000, "RATE_LIMITED"],
      [400, 2635, "VERSION_RETIRED"],
      [503, 1, "UNAVAILABLE"],
      [400, 100, "REQUEST_REFUSED"],
      // An error may come with 200.
      [200, 190, "ACCESS_DENIED"],
    ] as const;
    for (const [status, code, expected] of cases) {
      const error = await failure(metaFailure(status, code, "Malformed access token test-access-token"));
      expect(error.code, `${status}/${code}`).toBe(expected);
      expect(error.message).not.toContain("token");
    }
    expect((await failure({ status: 502, body: "<html>" })).code).toBe("UNAVAILABLE");
    expect((await failure({ status: 200, body: "<html>" })).code).toBe("RESPONSE_INVALID");
    expect((await failure({ status: 200, body: "{}" })).code).toBe("RESPONSE_INVALID");
  });

  it("refuses the whole answer when a row does not say whose, when or in which currency", async () => {
    expect((await failure(metaAccount({ currency: "USD" }))).code).toBe("CURRENCY");
    expect((await failure(metaAccount({ timezone_name: "Asia/Ho_Chi_Minh" }))).code).toBe("TIME_ZONE");
    expect((await failure(metaAccount({ timezone_name: undefined }))).code).toBe("RESPONSE_INVALID");
    for (const more of [
      { campaign_id: undefined },
      { date_stop: "2027-01-15" },
      { date_start: "2027-01-15", date_stop: "2027-01-15" },
      { account_currency: undefined },
    ])
      expect((await failure(...metaRead([row(), row(more)]))).code, JSON.stringify(more)).toBe(
        "RESPONSE_INVALID",
      );
    expect((await failure(...metaRead([row({ account_currency: "USD" })]))).code).toBe("CURRENCY");
  });

  it("names a day whose figures cannot be read, and takes a left-out count as not known", async () => {
    const at = (date: string, more = {}) => metaRow("601", "IG05", date, "1", more);
    const { report } = read(
      ...metaRead([
        at("2027-01-10", { spend: "1,50" }),
        at("2027-01-11", { impressions: "many" }),
        at("2027-01-12", { impressions: undefined, inline_link_clicks: undefined, actions: undefined }),
        at("2027-01-13", { actions: [] }),
        // The same row on two pages counts once; two different ones cannot both be right.
        at("2027-01-14"),
        at("2027-01-14"),
        at("2027-01-09"),
        at("2027-01-09", { spend: "2" }),
      ]),
    );
    const { days, unreadable } = await report;
    expect(unreadable.map((d) => d.date).sort()).toEqual(["2027-01-09", "2027-01-10", "2027-01-11"]);
    expect(days.map((d) => [d.date, d.spendCents, d.impressions, d.clicks, d.conversations])).toEqual([
      ["2027-01-12", 100, null, null, null],
      ["2027-01-13", 100, 1000, 20, null],
      ["2027-01-14", 100, 1000, 20, 3],
    ]);
  });

  it("reads an amount exactly or not at all", () => {
    expect(["0", "12.3", "12.34", "12.3400", 2352.45].map(metaCents)).toEqual([0, 1230, 1234, 1234, 235_245]);
    expect(["", "12.345", "-1", "1e3", "1.234,00", "R$ 1", null, {}].map(metaCents)).toEqual(
      Array(8).fill(null),
    );
  });
});

describe("the ad platforms' transport", () => {
  it("sends over https only", async () => {
    await expect(httpsSend({ url: "http://graph.facebook.com/", headers: {} })).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });
});
