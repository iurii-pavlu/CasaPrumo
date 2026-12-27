import { describe, expect, it } from "vitest";
import { adSpendDays } from "@/demo/ad-spend";
import { campaigns } from "@/demo/marketing";
import {
  applySpend,
  costPerLead,
  isSpendEntry,
  parseSpendForm,
  planImport,
  spendFreshness,
  type SpendDay,
  type SpendForm,
} from "./ad-spend";
import type { CampaignRow } from "./campaign-logic";

const TODAY = "2027-01-15";

const form = (patch: Partial<SpendForm> = {}): SpendForm => ({
  campaignId: "ig",
  date: "2027-01-14",
  spend: "35,50",
  impressions: "",
  clicks: "",
  conversations: "",
  ...patch,
});

const day = (patch: Partial<SpendDay> = {}): SpendDay => ({
  campaignId: "ig",
  date: "2027-01-14",
  spendCents: 3550,
  impressions: null,
  clicks: null,
  conversations: null,
  source: "manual",
  version: 1,
  ...patch,
});

const row = (patch: Partial<CampaignRow> = {}): CampaignRow => ({
  id: "ig",
  code: "IG05",
  name: "Reels",
  channel: "meta",
  cityId: null,
  contractorId: null,
  active: true,
  leads: 0,
  spendCents: null,
  lastSpend: null,
  ...patch,
});

describe("the spend form (C-04)", () => {
  it("reads reais to centavos and leaves unknown counts empty", () => {
    expect(parseSpendForm(form({ spend: "R$ 1.234,5", impressions: "1.250", clicks: "0" }), TODAY)).toEqual({
      ok: true,
      value: {
        campaignId: "ig",
        date: "2027-01-14",
        spendCents: 123450,
        impressions: 1250,
        clicks: 0,
        conversations: null,
      },
    });
    // A day without spend is an answer, not a gap.
    expect(parseSpendForm(form({ spend: "0", date: TODAY }), TODAY)).toMatchObject({
      value: { spendCents: 0 },
    });
  });

  it("refuses what cannot be a day of spend", () => {
    const errors = (patch: Partial<SpendForm>) => {
      const parsed = parseSpendForm(form(patch), TODAY);
      return parsed.ok ? null : parsed.errors;
    };
    expect(errors({ campaignId: "", spend: " " })).toEqual({ campaignId: "required", spend: "required" });
    expect(errors({ spend: "-5" })).toEqual({ spend: "invalid" });
    expect(errors({ spend: "12,345" })).toEqual({ spend: "invalid" });
    expect(errors({ spend: "100.000,01" })).toEqual({ spend: "range" });
    expect(errors({ date: "2027-01-16" })).toEqual({ date: "future" });
    expect(errors({ date: "2027-02-30" })).toEqual({ date: "invalid" });
    expect(errors({ clicks: "2,5", conversations: "x" })).toEqual({
      clicks: "count",
      conversations: "count",
    });
  });

  it("holds an imported row to the same rules", () => {
    expect(isSpendEntry(day(), TODAY)).toBe(true);
    expect(isSpendEntry(day({ spendCents: 10.5 }), TODAY)).toBe(false);
    expect(isSpendEntry(day({ spendCents: 10_000_001 }), TODAY)).toBe(false);
    expect(isSpendEntry(day({ date: "2027-01-16" }), TODAY)).toBe(false);
    expect(isSpendEntry(day({ clicks: -1 }), TODAY)).toBe(false);
  });
});

describe("what an import does", () => {
  it("tells new days from changed ones and leaves equal ones alone", () => {
    const saved = [day(), day({ date: "2027-01-13", spendCents: 1000, clicks: 3 })];
    const plan = planImport(
      [day(), day({ date: "2027-01-13", spendCents: 1000, clicks: 4 }), day({ date: "2027-01-12" })],
      saved,
    );
    expect(plan.unchanged).toBe(1);
    expect(plan.added.map((d) => d.date)).toEqual(["2027-01-12"]);
    expect(plan.changed.map(({ before, after }) => [before.clicks, after.clicks])).toEqual([[3, 4]]);
  });

  it("replaces a day in the demo instead of adding to it", () => {
    const now = new Date("2027-01-15T12:00:00Z");
    const first = applySpend([row()], [], [day()], "manual", now);
    expect(first.rows[0]).toMatchObject({
      spendCents: 3550,
      lastSpend: { date: "2027-01-14", savedAt: now.toISOString(), source: "manual" },
    });
    const second = applySpend(first.rows, first.days, [day({ spendCents: 5000 })], "csv", now);
    expect(second.rows[0]!.spendCents).toBe(5000);
    expect(second.days).toEqual([day({ spendCents: 5000, source: "csv", version: 2 })]);
  });
});

describe("the figures around it", () => {
  it("gives each channel its latest day and its latest save", () => {
    const rows = [
      row({ lastSpend: { date: "2027-01-14", savedAt: "2027-01-14T10:00:00.000Z", source: "manual" } }),
      row({ lastSpend: { date: "2027-01-10", savedAt: "2027-01-15T10:00:00.000Z", source: "csv" } }),
      row({ channel: "google_ads" }),
    ];
    expect(spendFreshness(rows)).toEqual([
      { channel: "meta", last: { date: "2027-01-14", savedAt: "2027-01-15T10:00:00.000Z", source: "csv" } },
    ]);
  });

  it("counts a lead's cost only when both sides are known", () => {
    expect(costPerLead(10_000, 3)).toBe(3333);
    expect(costPerLead(null, 3)).toBeNull();
    expect(costPerLead(10_000, 0)).toBeNull();
  });

  it("the demo's days add up to each campaign's week", () => {
    for (const c of campaigns) {
      const days = adSpendDays.filter((d) => d.code === c.code);
      expect(days).toHaveLength(7);
      expect(days.reduce((sum, d) => sum + d.spendCents, 0)).toBe(c.spendCents);
    }
    expect(adSpendDays.at(-1)!.date).toBe("2026-12-06");
  });
});
