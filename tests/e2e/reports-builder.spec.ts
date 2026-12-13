import { readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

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
  await expect(page.getByTestId("report-notes")).toContainText("только операции этого города");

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

test("PDF opens a printable page", async ({ page }) => {
  await open(page, "/reports?tab=builder");
  await page.getByLabel("Тип отчёта", { exact: true }).selectOption("channels");
  await page.getByRole("link", { name: "PDF (печать)" }).click();
  await expect(page).toHaveURL(/\/print\/report\?type=channels&period=week&city=all/);
  const doc = page.getByTestId("report-print");
  await expect(doc).toContainText("CASA PRUMO");
  await expect(doc).toContainText("Каналы");
  await expect(page.getByRole("button", { name: "Печать / сохранить в PDF" })).toBeVisible();
  await shoot(page, "print");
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
