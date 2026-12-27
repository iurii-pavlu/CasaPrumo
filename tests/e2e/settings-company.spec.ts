import { expect, test, type BrowserContext, type Page } from "./fixtures";

/** A-28a: Settings → «Компания». The target ticket is one value shared with the quote. */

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

async function openCompany(page: Page) {
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/settings\/company$/);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screens for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/settings-${name}-${width}.png`, fullPage: true });
}

async function setTarget(page: Page, value: string) {
  const form = page.getByTestId("company-quote-settings");
  await form.getByLabel("Цель среднего чека").fill(value);
  await form.getByRole("button", { name: "Сохранить" }).click();
}

const isPhone = (width = 0) => width < 768;

test("Settings opens on «Компания» with the target, travel, stages and prices", async ({ page }) => {
  const errors = collectErrors(page);
  await openCompany(page);
  const tabs = page.getByRole("navigation", { name: "Вкладки настроек" });
  await expect(tabs.getByRole("link", { name: "Компания" })).toHaveAttribute("aria-current", "page");

  const form = page.getByTestId("company-quote-settings");
  await expect(form.getByLabel("Цель среднего чека")).toHaveValue("750");
  await expect(form.getByLabel("Потолок выше 3,2 м")).toHaveValue("30");
  await expect(form.getByLabel("Срочно")).toHaveValue("25");
  await expect(form.getByLabel("Керамогранит, за узел")).toHaveValue("80");
  await expect(form.getByLabel("Минимальный заказ с мойкой")).toHaveValue("250");
  await expect(form.getByLabel("Наш расход на выезд, Балнеариу-Камбориу")).toHaveValue("35");
  await expect(form.getByLabel("Мин. фото после работы")).toHaveValue("2");

  await expect(page.getByTestId("company-stages")).toContainText("Этап 2 · Итажаи, Итапема");
  await expect(page.getByTestId("company-stages")).toContainText("средний OKR спринта от 0,7");
  await expect(page.getByTestId("company-prices")).toContainText("Комбо Apartamento Novo");
  await expect(page.getByTestId("company-prices")).toContainText("R$ 1.190");
  await expect(page.getByTestId("company-statuses")).toContainText("Сдано и оплачено");
  await expect(page.getByTestId("company-hours")).toContainText("08:00–12:00");
  // The demo shows the official holidays, read-only (C-02).
  await expect(page.getByTestId("company-holidays")).toContainText("07/09/2027 Вт · День независимости");
  await expect(page.getByTestId("company-holidays").getByRole("button")).toHaveCount(0);
  await expect(page.getByTestId("company-legal")).toContainText("XX.XXX.XXX/0001-XX");
  await shoot(page, "company");
  expect(errors).toEqual([]);
});

test("the minimum after-photos takes 0–20 and is saved", async ({ page }) => {
  const errors = collectErrors(page);
  await openCompany(page);
  const form = page.getByTestId("company-quote-settings");
  const minPhotos = form.getByLabel("Мин. фото после работы");
  await minPhotos.fill("21");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form.getByText("Значение вне допустимых границ")).toBeVisible();
  await minPhotos.fill("3");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Мин. фото после работы: 2 → 3")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("company-quote-settings").getByLabel("Мин. фото после работы")).toHaveValue(
    "3",
  );
  expect(errors).toEqual([]);
});

test("the case answer times take 1–720 hours and are saved", async ({ page }) => {
  const errors = collectErrors(page);
  await openCompany(page);
  const form = page.getByTestId("company-quote-settings");
  await expect(form.getByTestId("company-cases")).toBeVisible();
  const complaint = form.getByLabel("Ответ на жалобу");
  await expect(complaint).toHaveValue("24");
  await expect(form.getByLabel("Ответ по гарантии")).toHaveValue("72");
  await complaint.fill("0");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form.getByText("Значение вне допустимых границ")).toBeVisible();
  await complaint.fill("12");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Ответ на жалобу, часов: 24 → 12")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("company-quote-settings").getByLabel("Ответ на жалобу")).toHaveValue("12");
  expect(errors).toEqual([]);
});

test("changing the R$ 750 target changes the quote warning", async ({ page, viewport }) => {
  const errors = collectErrors(page);
  await openCompany(page);
  await setTarget(page, "900");
  await expect(page.getByText("Сохранено 1 изменение")).toBeVisible();
  await expect(page.getByText("Цель среднего чека: R$ 750 → R$ 900")).toBeVisible();

  await page.goto("/orders/quote/0151");
  await expect(page.getByTestId("target-warning")).toContainText("Чек R$ 530 ниже цели R$ 900 на R$ 370");

  await page.goto("/settings/company");
  await setTarget(page, "500");
  await page.goto("/orders/quote/0151");
  const total = isPhone(viewport?.width) ? page.getByTestId("quote-sticky") : page.getByTestId("quote-total");
  await expect(total).toContainText("R$ 530");
  await expect(page.getByTestId("target-warning")).toHaveCount(0);
  await expect(page.getByTestId("target-met")).toContainText("Чек R$ 530 не ниже цели R$ 500");

  await page.goto("/settings/company");
  await page.getByRole("button", { name: "Вернуть демо-значения" }).click();
  await expect(page.getByTestId("company-quote-settings").getByLabel("Цель среднего чека")).toHaveValue(
    "750",
  );
  await page.goto("/orders/quote/0151");
  await expect(page.getByTestId("target-warning")).toContainText("ниже цели R$ 750 на R$ 220");
  expect(errors).toEqual([]);
});

test("a bad value is named and nothing is saved", async ({ page }) => {
  await openCompany(page);
  const form = page.getByTestId("company-quote-settings");
  await form.getByLabel("Срочно").fill("abc");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form.getByText("Введите процент, например 30 или 25,5")).toBeVisible();
  await expect(form.getByLabel("Срочно")).toHaveAttribute("aria-invalid", "true");
  expect(await page.evaluate(() => window.localStorage.getItem("cp:company-settings"))).toBeNull();
  await shoot(page, "company-error");
});

test("only the owner opens «Компания»", async ({ page, context }) => {
  await asRole(context, "manager");
  await page.goto("/settings/company");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("company-quote-settings")).toHaveCount(0);
});

test("Portuguese labels", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: "http://localhost:3100" }]);
  await openCompany(page);
  await expect(page.getByTestId("company-quote-settings")).toContainText("Meta de ticket médio");
  await expect(page.getByTestId("company-stages")).toContainText("Cidades e etapas");
});
