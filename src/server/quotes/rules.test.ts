import { describe, expect, it } from "vitest";
import { pricingSettings } from "@/demo/pricing";
import { defaultQuoteSettings } from "./rules";

describe("quote settings defaults", () => {
  it("are the values the Phase A quote screen uses until Settings saves its own", () => {
    expect(defaultQuoteSettings).toEqual({
      targetTicketCents: pricingSettings.targetTicketCents,
      highCeilingBp: pricingSettings.highCeilingBp,
      porcelainPerPointCents: pricingSettings.porcelainPerPointCents,
      urgentBp: pricingSettings.urgentBp,
      washingMinimumCents: pricingSettings.washingMinimumCents,
      validityDays: pricingSettings.validityDays,
    });
  });
});
