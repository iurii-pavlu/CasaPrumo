import { describe, expect, it } from "vitest";
import { openPeriodStart } from "./snapshot";

describe("open periods of the margin recompute (B-19b)", () => {
  it("start on the first day of the previous São Paulo month", () => {
    expect(openPeriodStart(new Date("2026-12-16T12:00:00Z"))).toBe("2026-11-01");
    expect(openPeriodStart(new Date("2027-01-05T12:00:00Z"))).toBe("2026-12-01");
    // 00:30 UTC on 1 March is still 28 February in São Paulo.
    expect(openPeriodStart(new Date("2027-03-01T00:30:00Z"))).toBe("2027-01-01");
  });
});
