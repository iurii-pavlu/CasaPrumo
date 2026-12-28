import { describe, expect, it } from "vitest";
import {
  formErrorsOf,
  leadDraftOf,
  parseLeadDraft,
  parsePhone,
  validateLead,
  type LeadDraft,
} from "./new-lead";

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

describe("a phone typed in a form (B-13, C-29)", () => {
  it("becomes E.164 with «+», however it is typed", () => {
    for (const typed of ["(47) 99123-4567", "47991234567", "+55 47 99123-4567", "047 99123-4567"])
      expect(parsePhone(typed)).toEqual({ ok: true, phoneE164: "+5547991234567" });
    expect(parsePhone("(47) 3322-1100")).toEqual({ ok: true, phoneE164: "+554733221100" });
  });

  it("is refused when empty or not Brazilian", () => {
    expect(parsePhone("  ")).toEqual({ ok: false, error: "required" });
    for (const typed of ["99123-4567", "+1 202 555 0100", "+34 612 345 678", "abc"])
      expect(parsePhone(typed)).toEqual({ ok: false, error: "invalid" });
  });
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

  it("the screen sends its form as it is and shows the server's field errors next to the fields", () => {
    const form = {
      phone: "47 99123-4567",
      name: "Ana",
      cityId: "blumenau" as const,
      district: "",
      task: "Cortina",
      source: "site" as const,
      campaignCode: "IG-03",
      photos: 2,
      consent: false,
    };
    expect(validateLead(form)).toEqual(["campaignCode"]);
    expect(validateLead({ ...form, campaignCode: "(ig03)" })).toEqual([]);
    expect(leadDraftOf(form)).toEqual({
      phone: "47 99123-4567",
      name: "Ana",
      cityId: "blumenau",
      district: "",
      task: "Cortina",
      source: "site",
      campaignCode: "IG-03",
      consent: false,
    });
    expect(formErrorsOf({ phone: "invalid", cityId: "invalid", campaignCode: "invalid" })).toEqual([
      "phone",
      "campaignCode",
    ]);
  });
});
