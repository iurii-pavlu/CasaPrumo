import { describe, expect, it } from "vitest";
import { reportFileName } from "@/features/reports/builder-logic";
import { demoRepositories } from "@/server/repositories/demo";
import { loadReportPreview } from "@/server/reports/preview";
import { parseReportQuery, printedReport, reportFile } from "./report";

const lines = (csv: string) => csv.replace(/^﻿/, "").trimEnd().split("\r\n");
const calendar = await demoRepositories.reports.calendar();
const parse = (query: string) => parseReportQuery(new URLSearchParams(query), calendar);

describe("report builder export", () => {
  it("accepts only known types, periods, days and cities", () => {
    expect(parse("")).toEqual({ type: "pnl", period: "week", city: "all", range: calendar.periods.week });
    expect(parse("type=orders&period=month&city=blumenau")).toMatchObject({
      type: "orders",
      period: "month",
      city: "blumenau",
    });
    expect(parse("type=salaries")).toBeNull();
    expect(parse("period=decade")).toBeNull();
    expect(parse("city=lisbon")).toBeNull();
    // A city that is not open yet has no tab, so no report either.
    expect(parse("city=itajai")).toBeNull();
    expect(parse("period=custom&from=2026-12-01&to=2026-12-05")!.range).toEqual({
      from: "2026-12-01",
      to: "2026-12-05",
    });
    expect(parse("period=custom&from=2026-12-05&to=2026-12-01")).toBeNull();
    expect(parse("period=custom&from=2026-12-01")).toBeNull();
  });

  it("settles the period the way the screen does", () => {
    // The demo has ad figures for its Marketing week only, as the builder shows.
    const spec = parse("type=contractors&period=month")!;
    expect(spec.period).toBe("week");
    expect(reportFileName(spec)).toBe("casa-prumo-contractors-2026-11-30-2026-12-06-all.csv");
  });

  it("writes the previewed table for the roles that may build it", async () => {
    const spec = parse("")!;
    const data = await demoRepositories.reports.load(spec);
    const ru = reportFile(data, "accountant", spec, "ru")!;
    expect(ru.fileName).toBe(reportFileName(spec));
    expect(lines(ru.content)[0]).toBe("Статья;Сумма");
    expect(lines(ru.content)).toContain("Выручка;4870,00");
    expect(lines(ru.content).at(-1)).toBe("Прибыль;3120,00");
    expect(ru.rowCount).toBeGreaterThan(0);

    const pt = reportFile(data, "owner", spec, "pt-BR")!;
    expect(lines(pt.content)[0]).not.toBe("Статья;Сумма");

    expect(reportFile(data, "manager", spec, "ru")).toBeNull();
    expect(reportFile(data, "installer", spec, "ru")).toBeNull();
    const ads = parse("type=ads")!;
    expect(reportFile(data, "accountant", ads, "ru")).toBeNull();
    expect(printedReport(data, "accountant", ads)).toBeNull();
    expect(lines(reportFile(data, "owner", ads, "ru")!.content)[0]).toBe(
      "Канал;Расход;Заявки;Сметы;Оплачено заказов;Сумма заказов;CAC;ROAS",
    );
  });

  it("every word of every report is translated", async () => {
    for (const type of ["pnl", "orders", "channels", "ads", "contractors", "installers"]) {
      const spec = parse(`type=${type}`)!;
      const data = await demoRepositories.reports.load(spec);
      for (const locale of ["ru", "pt-BR"] as const)
        // A missing message comes back as its key.
        expect(reportFile(data, "owner", spec, locale)!.content, type).not.toMatch(
          /(reports|finance|marketing|metrics|cities)\.\w/,
        );
    }
  });

  it("names a payout for several cities in both languages", async () => {
    const spec = parse("type=installers&period=month&city=blumenau")!;
    const data = await demoRepositories.reports.load(spec);
    const person = data.people.find((p) => p.role === "installer")!;
    const expense = data.ledger.find((e) => e.type === "expense")!;
    const payout = { ...expense, category: "payouts" as const, personId: person.id, cityId: undefined };
    const sources = { ...data, ledger: [{ ...payout, date: spec.range.from }] };
    const name = person.displayName;
    expect(reportFile(sources, "accountant", spec, "ru")!.content).toContain(`${name.ru} · не за один город`);
    expect(reportFile(sources, "owner", spec, "pt-BR")!.content).toContain(
      `${name["pt-BR"]} · mais de uma cidade`,
    );
  });

  it("the P&L file of one city names the costs it leaves out; the file of all cities does not", async () => {
    const spec = parse("type=pnl&city=blumenau")!;
    const data = await demoRepositories.reports.load(spec);
    const expense = data.ledger.find((e) => e.type === "expense")!;
    const noCity = { ...expense, date: spec.range.from, cityId: undefined };
    const sources = {
      ...data,
      ledger: [
        { ...noCity, id: "rent", category: "software" as const, amountCents: 7_000 },
        { ...noCity, id: "pay", category: "payouts" as const, amountCents: 25_000 },
      ],
    };
    for (const role of ["owner", "accountant"] as const)
      expect(lines(reportFile(sources, role, spec, "ru")!.content).slice(-3)).toEqual([
        "Прибыль;0,00",
        "Общие расходы без города (не входят в результат города);70,00",
        "Выплаты за работу в разных городах (не входят в результат города);250,00",
      ]);
    expect(reportFile(sources, "owner", spec, "pt-BR")!.content).toContain(
      "Despesas gerais sem cidade (fora do resultado da cidade);70,00",
    );
    const all = reportFile(sources, "owner", { ...spec, city: "all" }, "ru")!.content;
    expect(lines(all).at(-1)).toBe("Прибыль;-320,00");
  });

  it("prints the report under the PDF's own name", async () => {
    const spec = parse("type=channels")!;
    const printed = printedReport(await demoRepositories.reports.load(spec), "owner", spec)!;
    expect(printed.content.fileName).toBe("casa-prumo-channels-2026-11-30-2026-12-06-all.pdf");
    expect(printed.content.report.spec).toEqual(spec);
    expect(printed.rowCount).toBe(printed.content.report.rows.length);
  });
});

describe("report preview", () => {
  const preview = (query: string, role: "owner" | "accountant" | null) =>
    loadReportPreview(demoRepositories, new URLSearchParams(query), role);

  it("gives the reader's tables under every city tab and no raw rows", async () => {
    const data = await preview("type=orders&period=sprint", "accountant");
    expect(Object.keys(data).sort()).toEqual(["calendar", "reports", "spec"]);
    expect(Object.keys(data.reports)).toEqual(["accountant"]);
    expect(Object.keys(data.reports.accountant!)).toEqual(["all", "blumenau", "balneario-camboriu"]);
    expect(JSON.stringify(data)).not.toContain("phoneMasked");
  });

  it("falls back to last week's P&L for a report the role may not build", async () => {
    const data = await preview("type=ads", "accountant");
    expect(data.spec).toMatchObject({ type: "pnl", period: "week" });
    expect((await preview("type=ads", "owner")).spec.type).toBe("ads");
    expect((await preview("type=orders&period=custom&from=x&to=y", "owner")).spec).toMatchObject({
      type: "orders",
      period: "week",
    });
  });

  it("the demo carries both readers' tables: the browser decides who is looking", async () => {
    const data = await preview("type=ads", null);
    expect(data.reports.owner!.all!.spec.type).toBe("ads");
    expect(data.reports.accountant).toEqual({});
  });
});
