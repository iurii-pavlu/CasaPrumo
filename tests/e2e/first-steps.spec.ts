import { expect, test, type Page } from "./fixtures";

/** B-51c: «Первые шаги» in the demo. Real saving is tests/e2e-auth/first-steps.spec.ts. */

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/first-steps-${name}-${width}.png`, fullPage: true });
}

test("Goals leads to the first steps: objectives, key results and progress only", async ({ page }) => {
  await page.goto("/goals");
  await page.getByTestId("first-steps-link").click();
  await expect(page.getByRole("heading", { level: 1, name: "Первые шаги" })).toBeVisible();

  const sprint = page.getByTestId("sprint-demo-sprint-1");
  await expect(sprint).toContainText("идёт");
  await expect(sprint).toContainText("26/11/2026–24/01/2027");
  await expect(sprint).toContainText("Выполнено 2 из 7");
  await expect(sprint).toContainText("53%");
  await expect(sprint.getByTestId("step-kr1")).toContainText("7 / 25");
  await expect(sprint.getByTestId("step-objective-later")).toContainText("позже");
  await expect(page.getByTestId("sprint-demo-preparation")).toContainText("завершён");
  // Nothing but the plan until the owner asks to change it.
  await expect(page.getByRole("button", { name: /^Изменить цель/ })).toHaveCount(0);
  await shoot(page, "ru");
});

test("the owner opens a mark and the forms; the demo says nothing is saved", async ({ page }) => {
  await page.goto("/goals/first-steps");
  await page.getByRole("button", { name: /^Отметить прогресс: Оплаченные заказы/ }).click();
  const mark = page.getByRole("dialog", { name: "Отметка по ключевому результату" });
  await mark.getByLabel("Новое значение").fill("8");
  await mark.getByTestId("checkin-save").click();
  await expect(page.getByText("Сейчас открыт демо-режим: отметка не сохранена.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(mark).toHaveCount(0);

  await page.getByTestId("steps-edit").click();
  await shoot(page, "editing");
  await page.getByRole("button", { name: "Изменить результат: Средний чек" }).click();
  const form = page.getByRole("dialog", { name: "Изменить ключевой результат" });
  await expect(form.getByLabel("Норма, R$")).toHaveValue("750");
  await form.getByLabel("Норма, R$").fill("0");
  await expect(form.getByTestId("steps-save")).toBeDisabled();
  await form.getByLabel("Кто считает").selectOption("lead_to_agreed_quote");
  await expect(form.getByLabel("Норма, %")).toBeVisible();
  await form.getByLabel("Норма, %").fill("30");
  await shoot(page, "form");
  await form.getByTestId("steps-save").click();
  await expect(page.getByText("Сейчас открыт демо-режим: изменения не сохраняются.")).toBeVisible();
});

test("without a plan the owner can load the ready one", async ({ page }) => {
  await page.goto("/goals/first-steps?state=empty");
  const card = page.getByTestId("launch-plan");
  await expect(card.getByLabel("Первый день спринта")).toHaveValue("2027-01-10");
  await expect(card.getByTestId("load-plan")).toBeEnabled();
  await shoot(page, "empty");
});

test("a manager reads the plan and changes nothing; a contractor has no such page", async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    if (!window.localStorage.getItem("cp:demo-role")) window.localStorage.setItem("cp:demo-role", "manager");
  });
  await page.goto("/goals/first-steps");
  await expect(page.getByTestId("step-kr1")).toBeVisible();
  await expect(page.getByTestId("steps-edit")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Отметить прогресс/ })).toHaveCount(0);
  await page.evaluate(() => window.localStorage.setItem("cp:demo-role", "contractor"));
  await page.reload();
  await expect(page.getByTestId("no-access")).toBeVisible();
  await page.goto("/goals");
  await expect(page.getByTestId("goals-screen")).toBeVisible();
  await expect(page.getByTestId("first-steps-link")).toHaveCount(0);
});

test("the page in Portuguese", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: "http://localhost:3100" }]);
  await page.goto("/goals/first-steps");
  await expect(page.getByRole("heading", { level: 1, name: "Primeiros passos" })).toBeVisible();
  await expect(page.getByTestId("sprint-demo-sprint-1")).toContainText("Concluídos 2 de 7");
  await expect(page.getByTestId("sprint-demo-preparation")).toContainText("Preparação");
  await shoot(page, "pt");
});
