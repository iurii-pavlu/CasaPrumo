import { describe, expect, it } from "vitest";
import { aiUsageDays } from "@/demo/ai-usage";
import { financePeriods } from "@/demo/finance";
import { roles } from "@/lib/permissions";
import { demoReportSources } from "@/server/repositories/demo";
import { reportTypes } from "./builder-logic";
import { aiUsageFor, reportFor, reportTypesFor } from "./report-access";

describe("reports access (docs/03_screens.md §8, docs/BACKEND.md §7)", () => {
  it("the owner builds every report, the accountant those without ad figures, nobody else any", () => {
    expect(reportTypesFor("owner")).toEqual(reportTypes);
    expect(reportTypesFor("accountant")).toEqual(["pnl", "orders", "channels", "installers"]);
    for (const role of ["manager", "installer", "contractor"] as const)
      expect(reportTypesFor(role)).toEqual([]);
    for (const role of roles)
      for (const type of reportTypes) {
        const spec = { type, period: "week", range: financePeriods.week, city: "all" } as const;
        const report = reportFor(role, spec, demoReportSources);
        expect(report !== null, `${role} ${type}`).toBe(reportTypesFor(role).includes(type));
      }
  });

  it("the accountant's reports leave out what Orders, Marketing and Team show", () => {
    const columns = (type: "orders" | "installers", role: "owner" | "accountant") =>
      reportFor(
        role,
        { type, period: "month", range: financePeriods.month, city: "all" },
        demoReportSources,
      )!.columns.map((c) => c.id);
    const kept = (type: "orders" | "installers") =>
      columns(type, "owner").filter((id) => !columns(type, "accountant").includes(id));
    expect(kept("orders")).toEqual(["source"]);
    expect(kept("installers")).toEqual(["orders", "revenue"]);
  });

  it("gives AI usage rows to the owner only", () => {
    for (const role of roles)
      expect(aiUsageFor(role), role).toHaveLength(role === "owner" ? aiUsageDays.length : 0);
  });
});
