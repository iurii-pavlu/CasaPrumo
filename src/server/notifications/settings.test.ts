import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, type Rule } from "./rules";
import { patchedRule, QUIET_HOUR_OPTIONS, validQuietHours } from "./settings";

const lead = DEFAULT_RULES.get("newLead") as Rule;

describe("notification settings (B-32b)", () => {
  it("applies a change the screen offers and gives a digest its default time", () => {
    expect(patchedRule(lead, { enabled: false })).toMatchObject({
      enabled: false,
      delivery: "instant",
      at: null,
    });
    expect(patchedRule(lead, { delivery: "daily" })).toMatchObject({ delivery: "daily", at: "09:00" });
    expect(patchedRule(lead, { delivery: "daily", at: "06:30" })).toMatchObject({ at: "06:30" });
    expect(patchedRule(lead, { delivery: "weekly" })).toMatchObject({ delivery: "weekly", at: "mon0730" });
    expect(patchedRule(lead, { delivery: "weekly", at: "mon0730fri1600" })).toMatchObject({
      at: "mon0730fri1600",
    });
    // Back to instant: the time goes.
    expect(patchedRule({ ...lead, delivery: "daily", at: "08:00" }, { delivery: "instant" })).toMatchObject({
      at: null,
    });
    // Who is told and the urgent mark never change here.
    expect(patchedRule(lead, { delivery: "hourly" })).toMatchObject({ recipients: "owner", urgent: false });
  });

  it("refuses a time the screen does not offer", () => {
    expect(patchedRule(lead, { delivery: "daily", at: "03:17" })).toBeNull();
    expect(patchedRule(lead, { delivery: "weekly", at: "sun2300" })).toBeNull();
    expect(patchedRule(lead, { delivery: "monthly" as never })).toBeNull();
  });

  it("takes quiet hours on full hours that differ", () => {
    expect(QUIET_HOUR_OPTIONS).toHaveLength(24);
    expect(validQuietHours({ from: "22:00", to: "06:00" })).toEqual({ from: "22:00", to: "06:00" });
    expect(validQuietHours({ from: "22:00", to: "22:00" })).toBeNull();
    expect(validQuietHours({ from: "22:30", to: "06:00" })).toBeNull();
    expect(validQuietHours({ from: "22:00" })).toBeNull();
    expect(validQuietHours("21:00–07:00")).toBeNull();
  });
});
