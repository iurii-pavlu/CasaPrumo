import { describe, expect, it } from "vitest";
import { pricingSettings } from "@/demo/pricing";
import { roles } from "@/lib/permissions";
import { calculateQuote, estimateMargin, suggestUpsells, type QuoteInput } from "@/features/quote/calc";
import { getQuoteContext, withCompanyTravel } from "@/features/quote/model";
import { demoQuoteSource } from "@/server/repositories/demo";
import {
  defaultCompanySettings,
  diffCompanySettings,
  draftFrom,
  formatBp,
  parseCompanyDraft,
  parseMoneyField,
  parsePercentBp,
  readStoredSettings,
  resetCompanySettings,
  saveCompanySettings,
  toPricingSettings,
  type CompanyDraft,
} from "./company-logic";

const patricia: QuoteInput = {
  channel: "B2C",
  priceStep: "base",
  items: [
    { serviceId: "tv-hidden-cable", qty: 1 },
    { serviceId: "roller-blind", qty: 1 },
  ],
  modifiers: { highCeiling: false, porcelainPoints: 0, urgent: false },
  travelFeeCents: 0,
};

const draft = (patch: Partial<CompanyDraft> = {}): CompanyDraft => ({
  ...draftFrom(defaultCompanySettings),
  ...patch,
});

describe("company settings defaults", () => {
  it("are the pricing seed: one R$ 750 target for Settings and the quote", () => {
    expect(defaultCompanySettings.targetTicketCents).toBe(75_000);
    expect(toPricingSettings(defaultCompanySettings)).toEqual(pricingSettings);
    expect(defaultCompanySettings.travel).toEqual({
      blumenau: { feeCents: 0, costCents: 2_000 },
      "balneario-camboriu": { feeCents: 0, costCents: 3_500 },
    });
  });

  it("show in the form as typed values", () => {
    expect(draftFrom(defaultCompanySettings)).toMatchObject({
      target: "750",
      highCeiling: "30",
      porcelain: "80",
      urgent: "25",
      washingMinimum: "250",
      validityDays: "7",
      travel: { blumenau: { fee: "0", cost: "20" } },
    });
  });
});

describe("parsing", () => {
  it("reads amounts in integer centavos, zero only where allowed", () => {
    expect(parseMoneyField("R$ 800", false)).toBe(80_000);
    expect(parseMoneyField("750,50", false)).toBe(75_050);
    expect(parseMoneyField("1.250", false)).toBe(125_000);
    expect(parseMoneyField("0", false)).toBeNull();
    expect(parseMoneyField("0", true)).toBe(0);
    expect(parseMoneyField("0,00", true)).toBe(0);
    expect(parseMoneyField("-5", true)).toBeNull();
    expect(parseMoneyField("abc", true)).toBeNull();
  });

  it("reads percentages as basis points without floats", () => {
    expect(parsePercentBp("30")).toBe(3_000);
    expect(parsePercentBp("25,5%")).toBe(2_550);
    expect(parsePercentBp("12.25")).toBe(1_225);
    expect(parsePercentBp("0")).toBe(0);
    expect(parsePercentBp("1,234")).toBeNull();
    expect(parsePercentBp("-3")).toBeNull();
    expect(formatBp(3_000)).toBe("30");
    expect(formatBp(2_550)).toBe("25,5");
    expect(formatBp(1_205)).toBe("12,05");
  });

  it("names every bad field and saves nothing", () => {
    const result = parseCompanyDraft(
      draft({
        target: "abc",
        highCeiling: "150",
        urgent: "x",
        validityDays: "0",
        travel: { blumenau: { fee: "-1", cost: "20" }, "balneario-camboriu": { fee: "0", cost: "35" } },
      }),
    );
    expect(result).toEqual({
      ok: false,
      errors: {
        target: "amount",
        highCeiling: "range",
        urgent: "percent",
        validityDays: "range",
        "travel.blumenau.fee": "amount",
      },
    });
  });
});

describe("min after-photos (jobs.rules)", () => {
  it("defaults to 2 and takes a whole number from 0 to 20", () => {
    expect(defaultCompanySettings.minPhotosAfter).toBe(2);
    expect(draftFrom(defaultCompanySettings).minPhotosAfter).toBe("2");
    const zero = parseCompanyDraft(draft({ minPhotosAfter: " 0 " }));
    expect(zero.ok && zero.value.minPhotosAfter).toBe(0);
    expect(parseCompanyDraft(draft({ minPhotosAfter: "21" }))).toEqual({
      ok: false,
      errors: { minPhotosAfter: "range" },
    });
    for (const bad of ["", "2,5", "-1", "три"])
      expect(parseCompanyDraft(draft({ minPhotosAfter: bad }))).toEqual({
        ok: false,
        errors: { minPhotosAfter: "count" },
      });
  });

  it("is one change in the diff and falls back to 2 when stored badly", () => {
    const result = saveCompanySettings("owner", defaultCompanySettings, draft({ minPhotosAfter: "4" }));
    expect(result.ok && result.changes).toEqual([{ field: "minPhotosAfter", kind: "count", from: 2, to: 4 }]);
    expect(readStoredSettings({ minPhotosAfter: 21 }).minPhotosAfter).toBe(2);
    expect(readStoredSettings({ minPhotosAfter: 5 }).minPhotosAfter).toBe(5);
  });

  it("takes the case answer times in whole hours from 1 to 720", () => {
    expect(defaultCompanySettings.complaintHours).toBe(24);
    expect(defaultCompanySettings.warrantyHours).toBe(72);
    expect(draftFrom(defaultCompanySettings)).toMatchObject({ complaintHours: "24", warrantyHours: "72" });
    const ok = parseCompanyDraft(draft({ complaintHours: " 12 ", warrantyHours: "720" }));
    expect(ok.ok && [ok.value.complaintHours, ok.value.warrantyHours]).toEqual([12, 720]);
    expect(parseCompanyDraft(draft({ complaintHours: "0", warrantyHours: "721" }))).toEqual({
      ok: false,
      errors: { complaintHours: "range", warrantyHours: "range" },
    });
    for (const bad of ["", "1,5", "-1", "abc"])
      expect(parseCompanyDraft(draft({ warrantyHours: bad }))).toEqual({
        ok: false,
        errors: { warrantyHours: "hours" },
      });
    const result = saveCompanySettings("owner", defaultCompanySettings, draft({ complaintHours: "48" }));
    expect(result.ok && result.changes).toEqual([
      { field: "complaintHours", kind: "hours", from: 24, to: 48 },
    ]);
    expect(readStoredSettings({ complaintHours: 0, warrantyHours: 100 })).toMatchObject({
      complaintHours: 24,
      warrantyHours: 100,
    });
  });
});

describe("minimum order with washing (quote.washing, B-50)", () => {
  it("is R$ 250 by default, takes R$ 0 to turn it off, and is one change in the diff", () => {
    expect(defaultCompanySettings.washingMinimumCents).toBe(25_000);
    const off = saveCompanySettings("owner", defaultCompanySettings, draft({ washingMinimum: "0" }));
    expect(off.ok && off.changes).toEqual([{ field: "washingMinimum", kind: "money", from: 25_000, to: 0 }]);
    expect(parseCompanyDraft(draft({ washingMinimum: "" }))).toEqual({
      ok: false,
      errors: { washingMinimum: "amount" },
    });
    expect(parseCompanyDraft(draft({ washingMinimum: "10000,01" }))).toEqual({
      ok: false,
      errors: { washingMinimum: "range" },
    });
    // A device that saved its settings before this field existed gets the default.
    expect(readStoredSettings({ targetTicketCents: 80_000 }).washingMinimumCents).toBe(25_000);
  });

  it("changes the quote at once", () => {
    const wall = { ...patricia, items: [{ serviceId: "fence-wall-wash", qty: 30 }] };
    const total = (washingMinimum: string) => {
      const saved = saveCompanySettings("owner", defaultCompanySettings, draft({ washingMinimum }));
      if (!saved.ok) throw new Error("expected a save");
      return calculateQuote(wall, toPricingSettings(saved.settings)).totalCents;
    };
    expect([total("250"), total("300"), total("0")]).toEqual([25_000, 30_000, 18_000]);
  });
});

describe("saving", () => {
  it("lets only the owner save or reset, in the rule itself", () => {
    for (const role of roles.filter((r) => r !== "owner")) {
      expect(() => saveCompanySettings(role, defaultCompanySettings, draft({ target: "800" }))).toThrow();
      expect(() => resetCompanySettings(role, defaultCompanySettings)).toThrow();
    }
    expect(saveCompanySettings("owner", defaultCompanySettings, draft({ target: "800" })).ok).toBe(true);
  });

  it("returns the changes for the journal diff", () => {
    const result = saveCompanySettings(
      "owner",
      defaultCompanySettings,
      draft({
        target: "800",
        urgent: "30",
        travel: { blumenau: { fee: "0", cost: "20" }, "balneario-camboriu": { fee: "40", cost: "35" } },
      }),
    );
    if (!result.ok) throw new Error("expected a save");
    expect(result.changes).toEqual([
      { field: "target", kind: "money", from: 75_000, to: 80_000 },
      { field: "urgent", kind: "percent", from: 2_500, to: 3_000 },
      { field: "travelFee", kind: "money", from: 0, to: 4_000, city: "balneario-camboriu" },
    ]);
    expect(diffCompanySettings(result.settings, result.settings)).toEqual([]);
    const back = resetCompanySettings("owner", result.settings);
    expect(back.ok && back.settings).toEqual(defaultCompanySettings);
  });
});

describe("the quote reads the same settings", () => {
  it("changing the target from R$ 750 to R$ 500 clears Patrícia's warning and upsells", () => {
    const before = toPricingSettings(defaultCompanySettings);
    expect(calculateQuote(patricia, before).gapToTargetCents).toBe(22_000);
    expect(suggestUpsells(patricia, before).length).toBeGreaterThan(0);

    const saved = saveCompanySettings("owner", defaultCompanySettings, draft({ target: "500" }));
    if (!saved.ok) throw new Error("expected a save");
    const after = toPricingSettings(saved.settings);
    expect(calculateQuote(patricia, after).gapToTargetCents).toBe(0);
    expect(suggestUpsells(patricia, after)).toEqual([]);
  });

  it("a higher target widens the gap", () => {
    const saved = saveCompanySettings("owner", defaultCompanySettings, draft({ target: "900" }));
    if (!saved.ok) throw new Error("expected a save");
    expect(calculateQuote(patricia, toPricingSettings(saved.settings)).gapToTargetCents).toBe(37_000);
  });

  it("modifiers and travel follow the settings", () => {
    const saved = saveCompanySettings(
      "owner",
      defaultCompanySettings,
      draft({
        highCeiling: "40",
        porcelain: "100",
        travel: { blumenau: { fee: "0", cost: "20" }, "balneario-camboriu": { fee: "50", cost: "60" } },
      }),
    );
    if (!saved.ok) throw new Error("expected a save");
    const settings = toPricingSettings(saved.settings);
    const ctx = withCompanyTravel(getQuoteContext(demoQuoteSource("0151")!), saved.settings);
    expect(ctx.seed.travel).toMatchObject({
      cityId: "balneario-camboriu",
      feeCents: 5_000,
      costCents: 6_000,
    });
    const totals = calculateQuote(
      {
        ...patricia,
        modifiers: { highCeiling: true, porcelainPoints: 2, urgent: false },
        travelFeeCents: ctx.seed.travel.feeCents,
      },
      settings,
    );
    // R$ 530 + 40% (R$ 212) + 2 × R$ 100 + R$ 50 travel.
    expect(totals.highCeilingCents).toBe(21_200);
    expect(totals.porcelainCents).toBe(20_000);
    expect(totals.totalCents).toBe(99_200);
    const margin = estimateMargin(
      { totals, travelCostCents: ctx.seed.travel.costCents, adCostCents: 0 },
      settings,
    );
    expect(margin.travelCostCents).toBe(6_000);
  });
});

describe("stored value", () => {
  it("falls back to the demo value for anything damaged", () => {
    expect(readStoredSettings(null)).toEqual(defaultCompanySettings);
    expect(
      readStoredSettings({
        targetTicketCents: 80_000,
        highCeilingBp: 12.5,
        urgentBp: -1,
        validityDays: "7",
        travel: { blumenau: { feeCents: 1_000, costCents: 1e12 } },
      }),
    ).toEqual({
      ...defaultCompanySettings,
      targetTicketCents: 80_000,
      travel: { ...defaultCompanySettings.travel, blumenau: { feeCents: 1_000, costCents: 2_000 } },
    });
  });
});
