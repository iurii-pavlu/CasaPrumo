import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/** A-33: Planner plan draft (S-02) and Friday review (S-03). */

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

/** Saved under test-results/screens for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/goals-${name}-${width}.png`, fullPage: true });
}

test("approved draft tasks appear on Goals, rejected ones do not", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/goals");
  await page.getByTestId("planner-link").click();
  await expect(page.getByTestId("planner-plan")).toBeVisible();
  await expect(page.getByTestId("planner-run-model")).toContainText("Claude (отчёты) · R$ 3,10");
  await shoot(page, "plan");

  const call = page.getByTestId("draft-pd1");
  await call.getByRole("button", { name: /^Одобрить:/ }).click();
  await expect(call).toContainText("одобрено");
  await page
    .getByTestId("draft-pd2")
    .getByRole("button", { name: /^Отклонить:/ })
    .click();
  await expect(page.getByTestId("planner-summary")).toContainText(
    "Ждут решения: 3 · одобрено: 1 · отклонено: 1",
  );

  await page.getByRole("link", { name: "Открыть задачи в Целях" }).click();
  await expect(page.getByTestId("goals-screen")).toBeVisible();
  const tasks = page.getByTestId("week-tasks");
  await expect(tasks).toContainText("Позвонить 3 салонам штор и предложить условия B2B");
  await expect(page.getByTestId("task-planner-pd1")).toContainText("Planner");
  await expect(tasks).not.toContainText("Сравнить стоимость заявки IG02 и IG03");
  await expect(page.getByTestId("planner-link")).toContainText("3 ждут");
  expect(errors).toEqual([]);
});

test("an edited draft keeps its edit and approve all clears the list", async ({ page }) => {
  await open(page, "/goals/plan");
  const row = page.getByTestId("draft-pd3");
  await row.getByRole("button", { name: /^Изменить:/ }).click();
  await row.getByLabel("Задача").fill("Посчитать юнит-экономику с бухгалтером");
  await row.getByRole("button", { name: "Сохранить" }).click();
  await expect(row).toContainText("изменено");
  await page.getByTestId("approve-all").click();
  await expect(page.getByTestId("approve-all")).toBeDisabled();
  await open(page, "/goals");
  await expect(page.getByTestId("week-tasks")).toContainText("Посчитать юнит-экономику с бухгалтером");
});

test("the Friday review shows KR deltas, three insights, the experiment and one check-in list", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await open(page, "/goals");
  await page.getByTestId("review-link").click();
  await expect(page.getByTestId("friday-review")).toBeVisible();
  await expect(page.getByTestId("delta-kr1")).toContainText("2 → 6");
  await expect(page.getByTestId("delta-kr1")).toContainText("+4");
  await expect(page.getByTestId("delta-kr2")).toContainText("R$ 970 → R$ 832");
  await expect(page.getByTestId("review-insights").getByRole("listitem")).toHaveCount(3);
  await expect(page.getByTestId("review-experiment")).toContainText("Фото в боте Direct");
  await expect(page.getByTestId("review-checkins").getByRole("listitem")).toHaveCount(7);
  await shoot(page, "review");
  await page.getByRole("button", { name: "Сохранить отметки" }).click();
  await expect(page.getByText("Сохранены отметки по 7 KR")).toBeVisible();
  await page.getByRole("link", { name: "Открыть в Метриках" }).click();
  await expect(page).toHaveURL(/\/metrics\?tab=experiments/);
  expect(errors).toEqual([]);
});

test("the manager has no Planner buttons and cannot open the draft or the review", async ({
  page,
  context,
}) => {
  await asRole(context, "manager");
  await open(page, "/goals");
  await expect(page.getByTestId("planner-link")).toHaveCount(0);
  await open(page, "/goals/plan");
  await expect(page.getByTestId("no-access")).toContainText("План от Planner одобряет только владелец.");
  await open(page, "/goals/review");
  await expect(page.getByTestId("no-access")).toContainText("Пятничный обзор видит только владелец.");
});

test("?state=empty says when the next plan comes", async ({ page }) => {
  await open(page, "/goals/plan?state=empty");
  await expect(page.getByText("Planner ещё не подготовил план. Следующий — Пн 14/12 в 07:30.")).toBeVisible();
});
