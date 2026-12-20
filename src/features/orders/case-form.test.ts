import { describe, expect, it } from "vitest";
import { defaultCaseRules, parseCaseRules, parseOpenCase, parseResolution, slaHoursOf } from "./case-form";

describe("case forms (B-20)", () => {
  it("opens a complaint or a warranty case with a cleaned description", () => {
    expect(parseOpenCase({ type: "complaint", description: "  Штора   задевает  подоконник " })).toEqual({
      ok: true,
      value: { type: "complaint", description: "Штора задевает подоконник" },
    });
    expect(parseOpenCase({ type: "refund", description: "ok?" })).toEqual({
      ok: false,
      errors: { type: "type" },
    });
    expect(parseOpenCase({ type: "warranty", description: " a  " })).toEqual({
      ok: false,
      errors: { description: "short" },
    });
    expect(parseOpenCase({ type: "warranty", description: "x".repeat(1001) })).toMatchObject({
      errors: { description: "long" },
    });
  });

  it("needs a resolution of 3 to 1000 characters", () => {
    expect(parseResolution("  Перевесили карниз  ")).toEqual({ ok: true, value: "Перевесили карниз" });
    expect(parseResolution("ok")).toEqual({ ok: false, errors: { resolution: "short" } });
    expect(parseResolution("y".repeat(1001))).toEqual({ ok: false, errors: { resolution: "long" } });
  });

  it("reads the answer-time setting strictly: whole hours from 1 to 720", () => {
    expect(slaHoursOf(defaultCaseRules, "complaint")).toBe(24);
    expect(slaHoursOf(defaultCaseRules, "warranty")).toBe(72);
    expect(parseCaseRules({ complaintHours: 12, warrantyHours: 48 })).toEqual({
      complaintHours: 12,
      warrantyHours: 48,
    });
    for (const bad of [
      null,
      [],
      {},
      { complaintHours: 0, warrantyHours: 48 },
      { complaintHours: 12.5, warrantyHours: 48 },
      { complaintHours: 12, warrantyHours: 721 },
      { complaintHours: 12, warrantyHours: 48, extra: 1 },
    ])
      expect(parseCaseRules(bad)).toBeNull();
  });
});
