import { verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AdsError } from "@/server/ads/errors";
import { recorded } from "@/server/ads/fixtures/recorded";
import type { AdsResponse } from "@/server/ads/transport";
import { readGa4Config } from "./config";
import {
  GA4_EMAIL,
  GA4_ENV,
  ga4Batch,
  ga4Config,
  ga4Failure,
  ga4KeyFile,
  ga4PublicKey,
  ga4Read,
  ga4Report,
  ga4Token,
} from "./fixtures/ga4";
import { Ga4Adapter } from "./ga4-adapter";

const RANGE = { from: "2027-01-01", to: "2027-01-14" };
const NOW = Date.parse("2027-01-15T09:15:00Z");

const read = (...answers: AdsResponse[]) => {
  const { transport, asked } = recorded(...answers);
  return { report: new Ga4Adapter(ga4Config(), transport, () => NOW).dailyTraffic(RANGE), asked };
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
/** The four reports with the first one replaced. */
const withFirst = (first: unknown) =>
  ga4Batch([first, ga4Report("eventCount", {}), ga4Report("sessions", {}), ga4Report("eventCount", {})]);

describe("Google Analytics settings (C-24)", () => {
  it("is off with no variable, on with both, and names the missing one", () => {
    expect(readGa4Config({})).toBeNull();
    expect(ga4Config()).toMatchObject({ propertyId: "123456789", clientEmail: GA4_EMAIL });
    expect(
      readGa4Config({ ...GA4_ENV, GA4_PROPERTY_ID: "properties/42" }, () => ga4KeyFile())!.propertyId,
    ).toBe("42");
    expect(() => readGa4Config({ ...GA4_ENV, GA4_PROPERTY_ID: "" })).toThrow(/GA4_PROPERTY_ID$/);
  });

  it("refuses the tag's id and a file that is no key, and repeats neither the path nor the file", () => {
    const unreadable = () => {
      throw new Error("ENOENT: /etc/casaprumo/ga4-test.json");
    };
    const cases: [Record<string, string>, () => string][] = [
      [{ ...GA4_ENV, GA4_PROPERTY_ID: "G-ABC123" }, () => ga4KeyFile()],
      [GA4_ENV, unreadable],
      [GA4_ENV, () => "PRIVATE not json"],
      [GA4_ENV, () => ga4KeyFile({ type: "authorized_user" })],
      [GA4_ENV, () => ga4KeyFile({ private_key: "PRIVATE broken" })],
    ];
    for (const [env, file] of cases)
      try {
        readGa4Config(env, file);
        expect.unreachable();
      } catch (error) {
        expect(error).toMatchObject({ code: "CONFIG_INVALID" });
        expect((error as Error).message).not.toMatch(/G-ABC|ga4-test|PRIVATE|authorized_user/);
      }
  });
});

describe("Google Analytics reports (C-24)", () => {
  it("signs in with the service account's key, for reading only, at Google's own address", async () => {
    const { report, asked } = read(...ga4Read({ "2027-01-14": 30 }));
    await report;
    const [token, question] = asked;
    expect(asked).toHaveLength(2);
    expect(token!.url).toBe("https://oauth2.googleapis.com/token");
    const form = new URLSearchParams(token!.body);
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [head, claims, signature] = form.get("assertion")!.split(".") as [string, string, string];
    const json = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString()) as unknown;
    expect(json(head)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(json(claims)).toEqual({
      iss: GA4_EMAIL,
      scope: "https://www.googleapis.com/auth/analytics.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: NOW / 1000,
      exp: NOW / 1000 + 600,
    });
    expect(
      verify("sha256", Buffer.from(`${head}.${claims}`), ga4PublicKey, Buffer.from(signature, "base64url")),
    ).toBe(true);
    expect(question!.url).toBe(
      "https://analyticsdata.googleapis.com/v1beta/properties/123456789:batchRunReports",
    );
    expect(question!.headers.Authorization).toBe("Bearer ya29.test-access-token");
    expect(question!.body).not.toMatch(/test-access-token|PRIVATE/);
  });

  it("asks for totals of a day only: no address, source, device or visitor comes back", async () => {
    const { report, asked } = read(
      ...ga4Read({ "2027-01-13": 21, "2027-01-14": 30 }, { "2027-01-14": 3 }, { "2027-01-14": 2 }),
    );
    expect(await report).toEqual({
      sessions: {
        days: new Map([
          ["2027-01-13", 21],
          ["2027-01-14", 30],
        ]),
        hidden: false,
      },
      whatsappClicks: { days: new Map([["2027-01-14", 3]]), hidden: false },
      aiSessions: { days: new Map([["2027-01-14", 2]]), hidden: false },
      aiWhatsappClicks: { days: new Map(), hidden: false },
    });
    const { requests } = JSON.parse(asked[1]!.body!) as {
      requests: { dimensions: unknown; metrics: { name: string }[]; dateRanges: unknown }[];
    };
    expect(requests.map((r) => r.metrics.map((m) => m.name))).toEqual([
      ["sessions"],
      ["eventCount"],
      ["sessions"],
      ["eventCount"],
    ]);
    for (const { dimensions, dateRanges } of requests) {
      expect(dimensions).toEqual([{ name: "date" }]);
      expect(dateRanges).toEqual([{ startDate: "2027-01-01", endDate: "2027-01-14" }]);
    }
  });

  it("tells the assistants by the whole source, or by Google's own channel", async () => {
    const { report, asked } = read(...ga4Read({}));
    await report;
    interface Filter {
      filter: { fieldName: string; stringFilter: { matchType: string; value: string } };
    }
    const { requests } = JSON.parse(asked[1]!.body!) as {
      requests: { dimensionFilter: { orGroup: { expressions: [Filter, Filter] } } }[];
    };
    const [source, channel] = requests[2]!.dimensionFilter.orGroup.expressions;
    expect(channel.filter).toEqual({
      fieldName: "sessionDefaultChannelGroup",
      stringFilter: { matchType: "EXACT", value: "AI Assistant" },
    });
    expect([source.filter.fieldName, source.filter.stringFilter.matchType]).toEqual([
      "sessionSource",
      "FULL_REGEXP",
    ]);
    const ai = new RegExp(`^(?:${source.filter.stringFilter.value})$`);
    for (const name of [
      "chatgpt.com",
      "gemini.google.com",
      "www.perplexity.ai",
      "copilot.microsoft.com",
      "claude.ai",
    ])
      expect([name, ai.test(name)]).toEqual([name, true]);
    // The paid ChatGPT channel has its own source (BACKEND §22.3).
    for (const name of ["google", "chatgpt_ads", "notclaude.ai", "claude.ai.example", "chatgptxcom"])
      expect([name, ai.test(name)]).toEqual([name, false]);
  });

  it("refuses the whole answer when it cannot be counted on", async () => {
    const good = { "2027-01-14": 30 };
    const answers: AdsResponse[] = [
      { status: 200, body: "<html>" },
      ga4Batch([ga4Report("sessions", good)]),
      withFirst(ga4Report("totalUsers", good)),
      withFirst(ga4Report("sessions", good, { timeZone: undefined })),
      withFirst(ga4Report("sessions", good, { samplingMetadatas: [{ samplesReadCount: "1" }] })),
      withFirst(ga4Report("sessions", good, { dataTruncationReasons: [{}] })),
      withFirst({ ...ga4Report("sessions", good), rowCount: 2 }),
      withFirst(ga4Report("sessions", { "2026-12-31": 1 })),
      withFirst(ga4Report("sessions", { "(other)": 1 })),
      withFirst(ga4Report("sessions", { "2027-01-14": 1.5 })),
      withFirst(ga4Report("sessions", { "2027-01-14": 1, "20270114": 1 })),
    ];
    for (const answer of answers)
      expect(await failure(ga4Token(), answer)).toMatchObject({ code: "RESPONSE_INVALID" });
  });

  it("refuses a property whose days are not São Paulo's, before any figure", async () => {
    expect(await failure(...ga4Read({}, {}, {}, {}, { timeZone: "America/Los_Angeles" }))).toMatchObject({
      code: "TIME_ZONE",
    });
  });

  it("says when Google may have kept rows back", async () => {
    for (const flag of ["subjectToThresholding", "dataLossFromOtherRow"])
      expect((await read(...ga4Read({}, {}, {}, {}, { [flag]: true })).report).sessions.hidden).toBe(true);
  });

  it("names a failure by its code and never repeats Google's words", async () => {
    const cases: [AdsResponse[], string][] = [
      [
        [{ status: 400, body: '{"error":"invalid_grant","error_description":"Google\'s own words"}' }],
        "ACCESS_DENIED",
      ],
      [[{ status: 400, body: '{"error":"disabled_client"}' }], "ACCESS_DENIED"],
      [[ga4Token(), ga4Failure(403, "PERMISSION_DENIED")], "ACCESS_DENIED"],
      [[ga4Token(), ga4Failure(429, "RESOURCE_EXHAUSTED")], "RATE_LIMITED"],
      [[ga4Token(), ga4Failure(503, "UNAVAILABLE")], "UNAVAILABLE"],
      [[ga4Token(), ga4Failure(400, "INVALID_ARGUMENT")], "REQUEST_REFUSED"],
      [[ga4Token(), { status: 404, body: "Not Found" }], "VERSION_RETIRED"],
    ];
    for (const [answers, code] of cases) {
      const error = await failure(...answers);
      expect(error.code).toBe(code);
      expect(error.message).not.toMatch(/own words|test-access-token/);
    }
    expect((await failure(ga4Token(), ga4Failure(403, "PERMISSION_DENIED"))).message).toBe(
      "Google Analytics answered 403, PERMISSION_DENIED",
    );
  });
});
