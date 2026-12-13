import { readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/** A-25a: Reports → Журнал и копии (S-21, docs/mockups/Log.dc.html). */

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

async function openReports(page: Page, query = "") {
  await page.goto(`/reports${query}`);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screenshots for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screenshots/reports-${name}-${width}.png`, fullPage: true });
}

test("shows the backup cards and today's journal", async ({ page }) => {
  const errors = collectErrors(page);
  await openReports(page);
  await expect(page.getByTestId("backup-full")).toContainText("Сегодня, 03:00");
  await expect(page.getByTestId("backup-full")).toContainText("Успешно · 142 МБ · проверка OK");
  await expect(page.getByTestId("backup-wal")).toContainText("2 мин");
  await expect(page.getByTestId("backup-restore")).toContainText("06/12");
  await expect(page.getByTestId("backup-restore")).toContainText("следующая 03/01");
  await expect(page.getByTestId("backup-offsite")).toContainText("Зашифрована");
  await expect(page.getByTestId("backup-offsite")).toContainText("7 дней, 4 недели, 12 месяцев");

  const journal = page.getByTestId("journal");
  await expect(page.getByTestId("journal-count")).toHaveText("Понедельник, 07/12/2026 · 13 записей");
  await expect(journal).toContainText("Patrícia · R$ 530, ниже цели R$ 750");
  await expect(journal).toContainText("Pix R$ 980 · Beatriz · заказ #0147");
  await expect(journal).toContainText("Записи нельзя изменить или удалить.");
  await expect(journal.getByRole("button", { name: /удалить|изменить/i })).toHaveCount(0);
  await shoot(page, "journal");
  expect(errors).toEqual([]);
});

test("filters combine and can be reset", async ({ page }) => {
  await openReports(page);
  const count = page.getByTestId("journal-count");
  await page.getByLabel("Человек", { exact: true }).selectOption({ label: "Мастер 1" });
  await expect(count).toHaveText("Понедельник, 07/12/2026 · 5 из 13");
  await page.getByLabel("Раздел", { exact: true }).selectOption({ label: "Монтажи" });
  await expect(count).toContainText("5 из 13");
  await page.getByLabel("Действие", { exact: true }).selectOption({ label: "Оплаты" });
  await expect(page.getByTestId("journal-empty")).toBeVisible();
  await page.getByRole("button", { name: "Сбросить фильтры" }).click();
  await expect(count).toHaveText("Понедельник, 07/12/2026 · 13 записей");

  await page.getByLabel("Действие", { exact: true }).selectOption({ label: "Оплаты" });
  await expect(count).toContainText("1 из 13");
  await expect(page.getByTestId("journal")).toContainText("Банк Inter");
  await shoot(page, "filtered");

  await page.getByLabel("День", { exact: true }).selectOption("2026-12-06");
  await page.getByLabel("Действие", { exact: true }).selectOption({ label: "Все действия" });
  await expect(count).toHaveText("Воскресенье, 06/12/2026 · 4 записи");
  await expect(page.getByTestId("journal")).toContainText("Проверка восстановления");
});

test("a row opens the read-only record with masked data", async ({ page }) => {
  await openReports(page);
  await page.getByRole("button", { name: "Открыть запись: Оплата получена, 11:15" }).click();
  const entry = page.getByTestId("journal-entry");
  await expect(entry).toContainText("Банк Inter · вебхук");
  await expect(entry).toContainText("Платёж pix-0147");
  await expect(entry).toContainText("Оплачен");
  await expect(entry).toContainText("CPF •••.482.•••-••");
  await expect(entry).toContainText("Запись нельзя изменить или удалить.");
  await shoot(page, "entry");
  await page.keyboard.press("Escape");
  await expect(entry).toBeHidden();
});

test("downloads the whole day as CSV", async ({ page }) => {
  await openReports(page);
  await page.getByLabel("Человек", { exact: true }).selectOption({ label: "Iurii" });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Скачать журнал за день (.csv)" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("casa-prumo-journal-2026-12-07.csv");
  const csv = readFileSync((await download.path())!, "utf8");
  const lines = csv.replace(/^﻿/, "").trimEnd().split("\r\n");
  expect(lines[0]).toBe("Дата и время;Кто;Раздел;Действие;Подробности;Канал;Результат");
  expect(lines).toHaveLength(14);
  expect(csv).toContain(
    "2026-12-07 17:20;Iurii;Заказы;Подготовил смету;Patrícia · R$ 530, ниже цели R$ 750;веб;OK",
  );
  await expect(page.getByText("Журнал за 07/12 скачан")).toBeVisible();
});

test("the chat answers about the journal", async ({ page }) => {
  await openReports(page);
  await page.getByRole("button", { name: "Обсудить цифры" }).click();
  const chat = page.getByRole("region", { name: "ИИ-помощник" });
  await expect(chat).toContainText("Кто сегодня менял сметы?");
  await expect(chat).toContainText("в 17:20 Iurii подготовил смету для Patrícia на R$ 530");
});

test("Portuguese labels", async ({ page }) => {
  await openReports(page);
  await page.getByRole("button", { name: "PT", exact: true }).click();
  await expect(page.getByTestId("journal-count")).toHaveText("Segunda-feira, 07/12/2026 · 13 registros");
  await expect(page.getByTestId("backup-full")).toContainText("Hoje, 03:00");
  await expect(page.getByTestId("journal")).toContainText("Pagamento recebido");
});

test("the accountant gets report exports only, no journal or backups", async ({ page, context }) => {
  await asRole(context, "accountant");
  await openReports(page);
  await expect(page.getByTestId("report-builder")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Расход ИИ" })).toHaveCount(0);
  await expect(page.getByTestId("journal")).toHaveCount(0);
  await expect(page.getByTestId("backup-cards")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Журнал и копии" })).toHaveCount(0);
  await openReports(page, "?tab=journal");
  await expect(page.getByTestId("journal")).toHaveCount(0);
  await openReports(page, "?tab=ai-usage");
  await expect(page.getByTestId("ai-usage")).toHaveCount(0);
});

test("the manager has no access to Reports", async ({ page, context }) => {
  await asRole(context, "manager");
  await openReports(page);
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("journal")).toHaveCount(0);
});
