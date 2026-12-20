import { expect, test, type Page } from "./fixtures";

/** A-21: Orders → Кейсы (S-06) and Тест цен (S-07). */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `test-results/screens/a21-${name}-${test.info().project.name}.png`,
    fullPage: true,
  });

test("Rafael's complaint is overdue, gets a WhatsApp answer and is closed", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/orders?tab=cases");
  const tab = page.getByTestId("cases-tab");
  await expect(tab).toBeVisible();
  await expect(page.getByRole("tab", { name: "Кейсы · 1" })).toBeVisible();
  await expect(tab.locator('[data-sla="overdue"]').first()).toContainText("06/12 18:00");
  await expect(tab.getByText("просрочено").first()).toBeVisible();
  await shot(page, "cases");

  await tab
    .getByRole("button", { name: /Rafael/ })
    .first()
    .click();
  const sheet = page.getByRole("dialog", { name: "Кейс · Rafael" });
  await expect(sheet.getByTestId("case-message")).toContainText("Olá, Rafael!");
  await expect(sheet.getByTestId("case-timeline").locator("li")).toHaveCount(2);
  await shot(page, "case-sheet");

  await sheet.getByRole("button", { name: "Написать в WhatsApp" }).click();
  await expect(page.getByText(/Демо: ссылка wa\.me\/.* не открывается/)).toBeVisible();
  await expect(sheet.getByText("В работе")).toBeVisible();
  await expect(sheet.getByTestId("case-timeline").locator("li")).toHaveCount(3);

  await sheet.getByRole("button", { name: "Закрыть кейс" }).click();
  const confirm = sheet.getByRole("button", { name: "Закрыть с этим решением" });
  await expect(confirm).toBeDisabled();
  await sheet.getByLabel("Решение").fill("Подняли карниз на 3 см");
  await confirm.click();
  await expect(sheet.getByTestId("case-resolution")).toContainText("Подняли карниз на 3 см");
  await page.keyboard.press("Escape");
  // Esc closes only the sheet. Before the A-32 shell fix it sometimes also sent the page to Goals
  // (the one red run of this test on main, f93ca14); keep that guarded.
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/orders\?tab=cases$/);

  await expect(page.getByRole("tab", { name: "Кейсы", exact: true })).toBeVisible();
  await expect(page.getByTestId("cases-none-open")).toHaveText("Открытых кейсов нет");
  expect(errors).toEqual([]);
});

test("«+ Кейс» opens a warranty case with a 72 h answer time (B-20)", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/orders?tab=cases");
  const tab = page.getByTestId("cases-tab");
  await expect(page.getByRole("tab", { name: "Кейсы · 1" })).toBeVisible();
  await tab.getByTestId("new-case").click();
  const form = page.getByTestId("new-case-form");
  await form.getByLabel("Гарантия").check();
  await form.getByRole("button", { name: "Открыть кейс" }).click();
  await expect(form.getByText("Напишите хотя бы 3 символа.")).toBeVisible();
  await form.getByLabel("Что случилось").fill("Ручка карниза отходит от стены");
  await form.getByRole("button", { name: "Открыть кейс" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText(/^Открыт кейс по заказу #\d{4}$/)).toBeVisible();
  await expect(page.getByRole("tab", { name: "Кейсы · 2" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("price test: +20% has 4 of 6 accepted, every step is still small n", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/orders?tab=price-test");
  const tab = page.getByTestId("price-test-tab");
  await expect(tab).toBeVisible();
  await expect(tab.getByTestId("price-test-verdict")).toHaveText(
    "Потолок пока не найден: на каждой ступени меньше 30 смет.",
  );
  const plus20 = tab.locator("tr, [data-testid='price-step-plus20']").filter({ hasText: "+20%" }).first();
  await expect(plus20).toContainText("67%");
  await expect(plus20).toContainText("4 из 6");
  await expect(plus20).toContainText("R$ 795");
  await expect(tab.locator("[data-below-min-n]").first()).toBeVisible();
  await expect(tab.getByText("эта неделя").first()).toBeVisible();
  await shot(page, "price-test");
  expect(errors).toEqual([]);
});

test("the owner sets the week's step and new quotes use it", async ({ page }) => {
  await page.goto("/orders?tab=price-test");
  await page.getByLabel("Ступень этой недели").selectOption("plus20");
  await expect(page.getByText("Ступень этой недели: +20%. Новые сметы пойдут по ней.")).toBeVisible();
  await page.goto("/orders/quote/0150");
  await expect(page.getByText("Ступень цены недели: +20%")).toBeVisible();
  // A quote that already has a draft keeps its step.
  await page.goto("/orders/quote/0151");
  await expect(page.getByText("Ступень цены недели: База")).toBeVisible();
});

test("the manager sees the week's step but cannot change it", async ({ page }) => {
  await page.goto("/orders?tab=price-test");
  await page.evaluate(() => window.localStorage.setItem("cp:demo-role", "manager"));
  await page.reload();
  await expect(page.getByTestId("week-step-readonly")).toHaveText(
    "Ступень этой недели: База. Меняет владелец.",
  );
  await expect(page.getByLabel("Ступень этой недели")).toHaveCount(0);
});
