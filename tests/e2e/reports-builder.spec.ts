import { readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "./fixtures";

/** A-25b: Reports → Отчёты (S-22) and Расход ИИ (S-23). */

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function asRole(context: BrowserContext, role: string) {
  await context.addInitScript((r) => window.localStorage.setItem("cp:demo-role", r), role);
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screenshots for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screenshots/reports-${name}-${width}.png`, fullPage: true });
}

test("the P&L report matches the week on Goals and Finance", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/reports?tab=builder");
  const preview = page.getByTestId("report-preview");
  await expect(page.getByTestId("report-caption")).toContainText("30/11–06/12 · Все города");
  await expect(preview).toContainText("Выручка");
  await expect(preview).toContainText("R$ 4.870,00");
  await expect(preview).toContainText("R$ 1.750,00");
  await expect(page.getByTestId("report-totals")).toContainText("Прибыль");
  await expect(page.getByTestId("report-totals")).toContainText("R$ 3.120,00");
  await expect(page.getByTestId("report-notes")).toContainText("Кассовый метод");
  await expect(page.getByText("Комментарий Planner")).toBeVisible();
  await shoot(page, "builder");
  expect(errors).toEqual([]);
});

test("type, period and city change the preview", async ({ page }) => {
  await open(page, "/reports?tab=builder");
  await page.getByLabel("Тип отчёта", { exact: true }).selectOption("orders");
  await page.getByLabel("Период", { exact: true }).selectOption("sprint");
  await expect(page.getByTestId("report-totals")).toContainText("Итого: 7 заказов");
  await page.getByLabel("Город", { exact: true }).selectOption("blumenau");
  await expect(page.getByTestId("report-caption")).toContainText("Блуменау");
  await expect(page.getByTestId("report-notes")).toContainText("согласованная цена заказов");

  // Campaign figures exist only for the week: the period list offers just that week.
  await page.getByLabel("Тип отчёта", { exact: true }).selectOption("contractors");
  await expect(page.getByLabel("Период", { exact: true }).locator("option")).toHaveCount(1);
  await expect(page.getByLabel("Период", { exact: true })).toHaveValue("week");
  await expect(page.getByTestId("report-caption")).toContainText("30/11–06/12");
  await expect(page.getByTestId("report-notes")).toContainText("только за неделю 30/11–06/12");
  await expect(page.getByTestId("report-preview")).toContainText("IG03 · Cortineiro embutido · Reels");
  await shoot(page, "builder-contractors");
});

test("downloads the previewed report as CSV", async ({ page }) => {
  await open(page, "/reports?tab=builder");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Скачать CSV" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("casa-prumo-pnl-2026-11-30-2026-12-06-all.csv");
  const csv = readFileSync((await download.path())!, "utf8");
  const lines = csv.replace(/^﻿/, "").trimEnd().split("\r\n");
  expect(lines[0]).toBe("Статья;Сумма");
  expect(lines).toContain("Выручка;4870,00");
  expect(lines.at(-1)).toBe("Прибыль;3120,00");
});

test("ads report: spend, orders and CAC of the channels, as Marketing", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/reports?tab=builder&type=ads");
  const totals = page.getByTestId("report-totals");
  // R$ 600 over 6 paid orders of the Marketing week.
  await expect(totals).toContainText("R$ 600,00");
  await expect(totals).toContainText("R$ 100,00");
  await expect(page.getByTestId("report-notes")).toContainText("данных мало");
  await shoot(page, "builder-ads");
  expect(errors).toEqual([]);
});

test("own days: the table and the file follow them, a wrong order is refused", async ({ page }) => {
  await open(page, "/reports?tab=builder");
  await page.getByLabel("Период", { exact: true }).selectOption("custom");
  await expect(page).toHaveURL(/period=custom&from=2026-11-30&to=2026-12-06/);
  await page.getByLabel("С", { exact: true }).fill("2026-11-26");
  await expect(page.getByTestId("report-caption")).toContainText("26/11–06/12");
  const csv = page.getByRole("button", { name: "Скачать CSV" });
  await page.getByLabel("По", { exact: true }).fill("2026-11-25");
  await expect(page.getByText("Выберите дни по порядку")).toBeVisible();
  await expect(csv).toBeDisabled();
  await page.getByLabel("По", { exact: true }).fill("2026-12-07");
  // The sprint's days: its profit, as on Goals.
  await expect(page.getByTestId("report-totals")).toContainText("R$ 5.640,00");
  await shoot(page, "builder-own-days");
  const [download] = await Promise.all([page.waitForEvent("download"), csv.click()]);
  expect(download.suggestedFilename()).toBe("casa-prumo-pnl-2026-11-26-2026-12-07-all.csv");
});

test("PDF: the page prints only after the server has recorded the export", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { printed: string[] };
    w.printed = [];
    window.print = () => void w.printed.push(document.title);
  });
  await open(page, "/reports?tab=builder");
  await page.getByLabel("Тип отчёта", { exact: true }).selectOption("channels");
  await page.getByRole("link", { name: "PDF (печать)" }).click();
  await expect(page).toHaveURL(/\/print\/report\?type=channels&period=week&city=all/);
  const doc = page.getByTestId("report-print");
  await expect(doc).toContainText("CASA PRUMO");
  await expect(doc).toContainText("Каналы");
  await expect(doc).toContainText("30/11/2026–06/12/2026");
  await shoot(page, "print");

  // The browser's own print command, before the button: no figures on paper.
  await page.emulateMedia({ media: "print" });
  await expect(doc).toBeHidden();
  await expect(page.getByTestId("report-print-first")).toBeVisible();
  await page.emulateMedia({ media: "screen" });

  const asked = page.waitForResponse((r) => r.url().includes("/api/exports/report?"));
  await page.getByRole("button", { name: "Печать / сохранить в PDF" }).click();
  expect((await asked).url()).toContain("format=pdf");
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed: string[] }).printed))
    .toEqual(["casa-prumo-channels-2026-11-30-2026-12-06-all"]);
  await page.emulateMedia({ media: "print" });
  await expect(doc).toBeVisible();
  await expect(page.getByTestId("report-print-first")).toBeHidden();
  await shoot(page, "print-paper");
});

test("AI usage: December against the daily cap", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/reports?tab=ai-usage");
  const usage = page.getByTestId("ai-usage");
  await expect(usage).toContainText("R$ 14,20");
  await expect(usage).toContainText("Claude R$ 9,80 · DeepSeek R$ 4,40");
  await expect(usage).toContainText("ни разу не достигнут");
  await expect(usage).toContainText("R$ 6,15");
  await expect(usage).toContainText("Пт 04/12");
  await expect(page.getByTestId("ai-installer-today")).toHaveText("Мастер 1 сегодня: 8 из 20 вопросов");
  await expect(page.getByTestId("ai-day")).toHaveCount(7);
  await expect(page.getByTestId("ai-usage-totals")).toContainText("R$ 14,20");
  await shoot(page, "ai-usage");

  await page.getByLabel("Человек", { exact: true }).selectOption({ label: "Мастер 1" });
  await expect(page.getByTestId("ai-usage-row")).toHaveCount(6);
  await expect(page.getByTestId("ai-usage-totals")).toContainText("R$ 1,65");
  expect(errors).toEqual([]);
});

test("Portuguese labels", async ({ page }) => {
  await open(page, "/reports?tab=ai-usage");
  await page.getByRole("button", { name: "PT", exact: true }).click();
  await expect(page.getByTestId("ai-usage")).toContainText("Gasto em dezembro");
  await expect(page.getByTestId("ai-installer-today")).toHaveText("Mestre hoje: 8 de 20 perguntas");
});

test("the accountant builds and exports reports", async ({ page, context }) => {
  await asRole(context, "accountant");
  await open(page, "/reports");
  await expect(page.getByTestId("report-builder")).toBeVisible();
  await expect(page.getByRole("button", { name: "Скачать CSV" })).toBeVisible();
  // No ad figures: Marketing is closed to the accountant.
  await expect(page.getByLabel("Тип отчёта", { exact: true }).locator("option")).toHaveText([
    "Прибыли и убытки (P&L)",
    "Заказы",
    "Каналы: доходы и расходы",
    "Мастера",
  ]);
  await page.getByLabel("Тип отчёта", { exact: true }).selectOption("orders");
  await expect(page.getByTestId("report-caption")).toContainText("30/11–06/12");
  await expect(page.getByTestId("report-table")).toContainText("Клиент");
  await expect(page.getByTestId("report-table")).not.toContainText("Источник");
  await open(page, "/print/report?type=pnl&period=sprint&city=all");
  await expect(page.getByTestId("report-print")).toContainText("R$ 5.640,00");
});

test("the manager gets no printable report", async ({ page, context }) => {
  // The server renders no report at all: the demo role is known only in the browser.
  const html = await (await page.request.get("/print/report?type=pnl&period=sprint&city=all")).text();
  expect(html).not.toContain("5.640");
  await asRole(context, "manager");
  await open(page, "/print/report?type=pnl&period=sprint&city=all");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("report-print")).toHaveCount(0);
});
