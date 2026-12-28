import { describe, expect, it } from "vitest";
import { campaignChannel, leadSource } from "@/db/schema/enums";
import { extraSourceCodes } from "@/demo/leads";
import { parseWaText } from "@/features/orders/new-lead";
import {
  campaignChannels,
  campaignUtmLink,
  campaignWaLink,
  nextCampaignCode,
  parseCampaignForm,
  sortCampaigns,
  sourceOfCampaign,
  type CampaignForm,
  type CampaignRow,
} from "./campaign-logic";

const form = (patch: Partial<CampaignForm> = {}): CampaignForm => ({
  code: "IG05",
  name: "Suporte de TV · Reels",
  channel: "meta",
  cityId: "blumenau",
  contractorId: "",
  ...patch,
});
const errorsOf = (patch: Partial<CampaignForm>) => {
  const parsed = parseCampaignForm(form(patch));
  return parsed.ok ? {} : parsed.errors;
};

describe("campaign form (C-01)", () => {
  it("has the channels of the database, each with a lead source that exists", () => {
    expect(campaignChannel.enumValues).toEqual(campaignChannels);
    for (const channel of campaignChannels)
      expect(leadSource.enumValues).toContain(sourceOfCampaign(channel));
  });

  it("tidies the code and the name; no contractor and every city are null", () => {
    expect(
      parseCampaignForm(form({ code: " (ig05) ", name: "  Suporte   de TV ", cityId: "all" })),
    ).toMatchObject({
      ok: true,
      value: { code: "IG05", name: "Suporte de TV", citySlug: null, contractorId: null },
    });
  });

  it("names the fields to correct", () => {
    expect(errorsOf({ code: "", name: " " })).toEqual({ code: "required", name: "required" });
    for (const code of ["I", "IG0001", "05IG", "ИГ05", "IG-5", "ABCDEF"])
      expect(errorsOf({ code }), code).toEqual({ code: "invalid" });
    expect(errorsOf({ name: "x".repeat(81) })).toEqual({ name: "long" });
    expect(errorsOf({ channel: "tv", cityId: "" })).toEqual({ channel: "invalid", cityId: "required" });
  });

  it("keeps the Instagram bot's code out of campaigns", () => {
    for (const code of Object.keys(extraSourceCodes))
      expect(errorsOf({ code })).toEqual({ code: "reserved" });
  });

  it("suggests the channel's next code", () => {
    const taken = ["IG03", "IG12", "GA01", "IGDM", "IGX9"];
    expect(nextCampaignCode("meta", taken)).toBe("IG13");
    expect(nextCampaignCode("google_ads", taken)).toBe("GA02");
    expect(nextCampaignCode("other", taken)).toBe("CP01");
  });
});

describe("campaign links (C-01, docs/UTM.md)", () => {
  it("the WhatsApp link opens the company's chat with the code, and the lead form reads it back", () => {
    const link = campaignWaLink("5547900000000", "IG05");
    expect(link).toBe(
      "https://wa.me/5547900000000?text=Ol%C3%A1!%20Quero%20um%20or%C3%A7amento%20%28IG05%29",
    );
    expect(parseWaText(link)).toEqual({ campaignCode: "IG05", phoneDigits: "5547900000000" });
    expect(parseWaText(new URL(link).searchParams.get("text")!).campaignCode).toBe("IG05");
  });

  it("every suggested code is found in the client's message", () => {
    for (const channel of campaignChannels) {
      const code = nextCampaignCode(channel, []);
      expect(parseCampaignForm(form({ code, channel })).ok).toBe(true);
      expect(parseWaText(`Olá! Quero um orçamento (${code})`).campaignCode).toBe(code);
    }
  });

  it("the site link gets the UTM parameters and keeps the rest of the address", () => {
    expect(campaignUtmLink("casaprumo.example/tv", "meta", "IG05")).toBe(
      "https://casaprumo.example/tv?utm_source=meta&utm_medium=paid_social&utm_campaign=IG05",
    );
    expect(
      campaignUtmLink("https://casaprumo.example/?cidade=bc&utm_source=old#precos", "google_ads", "GA03"),
    ).toBe("https://casaprumo.example/?cidade=bc&utm_source=google&utm_medium=cpc&utm_campaign=GA03#precos");
  });

  it("anything that is not a web address gives no link", () => {
    for (const page of ["", "  ", "casaprumo", "javascript:alert(1)", "ftp://casaprumo.example", "https://"])
      expect(campaignUtmLink(page, "meta", "IG05"), page).toBeNull();
  });
});

it("open campaigns come first, then by code", () => {
  const row = (code: string, active: boolean) => ({ code, active }) as CampaignRow;
  expect(
    sortCampaigns([row("IG04", true), row("GA01", false), row("IG02", true)]).map((c) => c.code),
  ).toEqual(["IG02", "IG04", "GA01"]);
});
