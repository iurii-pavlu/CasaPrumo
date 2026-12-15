import { describe, expect, it } from "vitest";
import { specFileName } from "@/features/reports/builder-logic";
import { demoRepositories } from "@/server/repositories/demo";
import { parseReportQuery, reportFile } from "./report";

const lines = (csv: string) => csv.replace(/^﻿/, "").trimEnd().split("\r\n");

describe("report builder export", () => {
  it("accepts only known types, periods and cities", () => {
    expect(parseReportQuery(new URLSearchParams())).toEqual({ type: "pnl", period: "week", city: "all" });
    expect(parseReportQuery(new URLSearchParams("type=orders&period=month&city=blumenau"))).toEqual({
      type: "orders",
      period: "month",
      city: "blumenau",
    });
    expect(parseReportQuery(new URLSearchParams("type=salaries"))).toBeNull();
    expect(parseReportQuery(new URLSearchParams("period=decade"))).toBeNull();
    expect(parseReportQuery(new URLSearchParams("city=lisbon"))).toBeNull();
  });

  it("settles the period the way the screen does", () => {
    // Contractors only have the campaign week, as the builder shows.
    const spec = parseReportQuery(new URLSearchParams("type=contractors&period=month"))!;
    expect(spec.period).toBe("week");
    expect(specFileName(spec)).toBe("casa-prumo-contractors-2026-11-30-2026-12-06-all.csv");
  });

  it("writes the previewed table for owner and accountant only", async () => {
    const data = await demoRepositories.reports.load();
    const spec = { type: "pnl", period: "week", city: "all" } as const;
    const ru = reportFile(data, "accountant", spec, "ru")!;
    expect(ru.fileName).toBe(specFileName(spec));
    expect(lines(ru.content)[0]).toBe("Статья;Сумма");
    expect(lines(ru.content)).toContain("Выручка;4870,00");
    expect(lines(ru.content).at(-1)).toBe("Прибыль;3120,00");
    expect(ru.rowCount).toBeGreaterThan(0);

    const pt = reportFile(data, "owner", spec, "pt-BR")!;
    expect(lines(pt.content)[0]).not.toBe("Статья;Сумма");

    expect(reportFile(data, "manager", spec, "ru")).toBeNull();
    expect(reportFile(data, "installer", spec, "ru")).toBeNull();
  });
});
