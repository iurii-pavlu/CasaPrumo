import { describe, expect, it } from "vitest";
import { aiDailyCapCents, aiUsageDays, aiUsagePeriod, installerDailyQuestions } from "@/demo/ai-usage";
import { company } from "@/demo/company";
import { aiUsageCsv, aiUsageRows, aiUsageSummary, aiUsers, questionsOn } from "./ai-usage-logic";

const summary = aiUsageSummary(aiUsageDays, aiUsagePeriod, aiDailyCapCents);

describe("AI usage agrees with Settings (docs/mockups/Settings.dc.html)", () => {
  it("December so far is R$ 14,20: Claude reports R$ 9,80, DeepSeek chats R$ 4,40", () => {
    expect(summary.totalCents).toBe(1_420);
    expect(summary.byModel.claudeReports).toBe(980);
    expect(summary.byModel.deepseekPro + summary.byModel.deepseekFlash).toBe(440);
  });

  it("never reached the R$ 10 daily cap; the most expensive day is Friday 04/12", () => {
    expect(aiDailyCapCents).toBe(1_000);
    expect(summary.capReachedDays).toBe(0);
    expect(summary.maxDay).toEqual({ date: "2026-12-04", costCents: 615, capReached: false });
  });

  it("lists every day of the period, also days without usage", () => {
    expect(summary.days.map((d) => d.date)).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
      "2026-12-07",
    ]);
    expect(summary.days.reduce((n, d) => n + d.costCents, 0)).toBe(summary.totalCents);
  });

  it("the installer asked 8 of 20 questions today, as in his app", () => {
    expect(questionsOn(aiUsageDays, "installer-1", company.today)).toBe(8);
    expect(installerDailyQuestions).toBe(20);
    for (const r of aiUsageDays.filter((d) => d.userId === "installer-1"))
      expect(r.questions, r.date).toBeLessThanOrEqual(installerDailyQuestions);
  });

  it("only the installer chat has a pre-filter", () => {
    expect(aiUsageDays.filter((r) => r.refusedByFilter > 0).every((r) => r.model === "deepseekFlash")).toBe(
      true,
    );
    expect(summary.refusedByFilter).toBe(6);
  });

  it("marks a day at or over the cap", () => {
    const over = aiUsageSummary([{ ...aiUsageDays[0], costCents: 1_000 }], aiUsagePeriod, 1_000);
    expect(over.capReachedDays).toBe(1);
  });
});

describe("AI usage table", () => {
  it("filters by person, newest day first", () => {
    const rows = aiUsageRows(aiUsageDays, "installer-1");
    expect(rows.every((r) => r.userId === "installer-1")).toBe(true);
    expect(rows[0].date).toBe("2026-12-07");
    expect(aiUsers(aiUsageDays)).toEqual(["owner", "installer-1"]);
  });

  it("exports CSV with money from centavos", () => {
    const csv = aiUsageCsv(aiUsageRows(aiUsageDays, "all"), {
      headers: ["d", "u", "m", "q", "ti", "to", "c", "r"],
      user: (id) => id,
      model: (m) => m,
      date: (iso) => iso,
    });
    const lines = csv.replace(/^﻿/, "").trimEnd().split("\r\n");
    expect(lines).toHaveLength(aiUsageDays.length + 1);
    expect(lines).toContain("2026-12-04;owner;claudeReports;1;61200;8900;5,20;0");
  });

  it("the seed is read-only", () => {
    expect(Object.isFrozen(aiUsageDays)).toBe(true);
    expect(() => {
      (aiUsageDays[0] as { costCents: number }).costCents = 0;
    }).toThrow(TypeError);
  });
});
