import { describe, expect, it } from "vitest";
import { aiUsageDays } from "@/demo/ai-usage";
import { roles } from "@/lib/permissions";
import { demoReportSources, reportTypes } from "./builder-logic";
import { aiUsageFor, reportFor } from "./report-access";

describe("reports access (docs/03_screens.md §8, docs/BACKEND.md §7)", () => {
  it("builds reports for the owner and the accountant only", () => {
    for (const role of roles) {
      const allowed = role === "owner" || role === "accountant";
      for (const type of reportTypes) {
        const report = reportFor(role, { type, period: "week", city: "all" }, demoReportSources);
        expect(report === null, `${role} ${type}`).toBe(!allowed);
      }
    }
  });

  it("gives AI usage rows to the owner only", () => {
    for (const role of roles)
      expect(aiUsageFor(role), role).toHaveLength(role === "owner" ? aiUsageDays.length : 0);
  });
});
