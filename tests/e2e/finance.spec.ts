import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/** A-23: Finance — Сводка, Операции, P&L. Numbers agree with Goals and the top bar. */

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

async function openFinance(page: Page, query = "") {
  await page.goto(`/finance${query}`);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screenshots for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screenshots/finance-${name}-${width}.png`, fullPage: true });
}

test("summary agrees with Goals and the top bar", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page);
  const kpis = page.getByTestId("finance-kpis");
  await expect(kpis).toContainText("R$ 8.430");
  await expect(kpis).toContainText("+R$ 980 сегодня");
  await expect(kpis).toContainText("R$ 86,05");
  await expect(page.getByTestId("finance-week-profit")).toHaveText("R$ 3.120");
  await expect(page.getByTestId("finance-mini-pnl")).toContainText("R$ 4.870");
  await expect(page.getByTestId("finance-mini-pnl")).toContainText("R$ 1.750");
  await expect(page.getByTestId("finance-cash-now")).toHaveText("R$ 8.430");
  await expect(page.getByTestId("finance-receipts")).toContainText("2 расхода без чека");
  await shoot(page, "summary");

  await page.goto("/goals");
  await expect(page.getByTestId("finance-week")).toContainText("R$ 3.120");
  expect(errors).toEqual([]);
});

test("ledger filters, opens an order and adds an entry", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page, "?tab=ledger");
  const ledger = page.getByTestId("finance-ledger");
  await expect(ledger).toContainText("Оплата заказа · Beatriz");
  await expect(ledger).toContainText("Итого, операций: 27");
  await shoot(page, "ledger");

  await ledger.getByRole("button", { name: "Расходы", exact: true }).click();
  await expect(ledger).not.toContainText("Оплата заказа · Beatriz");
  await expect(ledger).toContainText("Meta Ads · Блуменау, неделя");

  await ledger.getByLabel("Только без чека").check();
  await expect(ledger).toContainText("Итого, операций: 2");
  await ledger.getByLabel("Только без чека").uncheck();

  await ledger.getByRole("button", { name: "Все", exact: true }).click();
  await ledger.getByRole("button", { name: "Открыть заказ #0129" }).click();
  const order = page.getByRole("dialog", { name: "Заказ #0129 · Eduardo" });
  await expect(order).toContainText("R$ 784,00");
  await order.getByRole("button", { name: "Close" }).click();
  await expect(order).toBeHidden();

  await ledger.getByRole("button", { name: "+ Операция" }).click();
  const form = page.getByTestId("add-entry-form");
  await form.getByLabel("Сумма, R$").fill("abc");
  await form.getByRole("button", { name: "Добавить" }).click();
  await expect(form).toContainText("Введите сумму больше нуля");
  await form.getByLabel("Сумма, R$").fill("180,00");
  await form.getByLabel("Описание").fill("Тестовый расход");
  await shoot(page, "add-entry");
  await form.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Операция добавлена (демо, не сохраняется)")).toBeVisible();
  await expect(ledger).toContainText("Тестовый расход");
  await expect(ledger).toContainText("новая");
  await expect(ledger).toContainText("Итого, операций: 28");
  expect(errors).toEqual([]);
});

test("P&L by period and by dimension", async ({ page }) => {
  const errors = collectErrors(page);
  await openFinance(page, "?tab=pnl");
  await expect(page.getByTestId("pnl-revenue")).toHaveText("R$ 4.870");
  await expect(page.getByTestId("pnl-costs")).toHaveText("R$ 1.750");
  await expect(page.getByTestId("pnl-profit")).toHaveText("R$ 3.120");
  const table = page.getByTestId("pnl-breakdown");
  await expect(table).toContainText("Блуменау");
  await expect(table).toContainText("Не распределено");
  await shoot(page, "pnl");

  await page.getByRole("button", { name: "Спринт 26/11–07/12" }).click();
  await expect(page.getByTestId("pnl-profit")).toHaveText("R$ 5.640");

  await table.getByRole("button", { name: "Каналы" }).click();
  await expect(table).toContainText("Рекомендации");
  await table.getByRole("button", { name: "Исполнители" }).click();
  await expect(table).toContainText("Мастер 1");
  await table.getByRole("button", { name: "Услуги" }).click();
  await expect(table).toContainText("Выезды на замер");
  expect(errors).toEqual([]);
});

test("the accountant sees Finance but cannot add entries", async ({ page, context }) => {
  await asRole(context, "accountant");
  await openFinance(page, "?tab=ledger");
  await expect(page.getByTestId("no-access")).toHaveCount(0);
  await expect(page.getByTestId("finance-ledger")).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Операция" })).toHaveCount(0);
});

test("the manager has no access to Finance", async ({ page, context }) => {
  await asRole(context, "manager");
  await openFinance(page);
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("finance-kpis")).toHaveCount(0);
});
