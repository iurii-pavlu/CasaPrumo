import { describe, expect, it } from "vitest";
import { parseLeadDraft, type LeadDraft } from "./new-lead";

const draft = (patch: Partial<LeadDraft> = {}): LeadDraft => ({
  phone: "(47) 99123-4567",
  name: " Ana ",
  cityId: "blumenau",
  district: " Velha ",
  task: " 3 cortinas na sala ",
  source: "ig_ads",
  campaignCode: "(ig03)",
  consent: true,
  ...patch,
});

describe("lead form on the server (B-13)", () => {
  it("normalises the phone to E.164, trims the text and upper-cases the campaign code", () => {
    expect(parseLeadDraft(draft())).toEqual({
      ok: true,
      value: {
        phoneE164: "+5547991234567",
        name: "Ana",
        citySlug: "blumenau",
        district: "Velha",
        task: "3 cortinas na sala",
        source: "ig_ads",
        campaignCode: "IG03",
        consent: true,
      },
    });
    expect(parseLeadDraft(draft({ district: "", campaignCode: "" }))).toMatchObject({
      ok: true,
      value: { district: null, campaignCode: null },
    });
  });

  it("names every field it refuses", () => {
    expect(
      parseLeadDraft(
        draft({
          phone: "+1 202 555 0100",
          name: "",
          cityId: "Blumenau!",
          task: "x".repeat(201),
          source: "constructor",
          campaignCode: "IG-03",
        }),
      ),
    ).toEqual({
      ok: false,
      errors: {
        phone: "invalid",
        name: "required",
        cityId: "invalid",
        task: "long",
        source: "invalid",
        campaignCode: "invalid",
      },
    });
    expect(parseLeadDraft(draft({ phone: " " }))).toMatchObject({ ok: false, errors: { phone: "required" } });
  });
});
