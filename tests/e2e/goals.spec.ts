import { expect, test, type Page } from "@playwright/test";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function openGoals(page: Page) {
  await page.goto("/goals");
  await expect(page.getByTestId("goals-screen")).toBeVisible();
}

test("shows the sprint, four objectives, tasks and finance week", async ({ page }) => {
  const errors = collectErrors(page);
  await openGoals(page);
  const sprint = page.getByTestId("sprint-card");
  await expect(sprint).toContainText("12 из 60");
  await expect(sprint).toContainText("0,53");
  await expect(sprint).toContainText("Прибыль за спринт — R$ 5.640");
  for (const id of ["o1", "o2", "o3", "o4"]) await expect(page.getByTestId(`objective-${id}`)).toBeVisible();
  await expect(page.getByTestId("objective-o1")).toContainText("R$ 812 / R$ 750");
  await expect(page.getByTestId("objective-o4")).toContainText("нет");
  await expect(page.getByTestId("week-tasks")).toContainText("Отправить портфолио 5 архитекторам");
  await expect(page.getByTestId("finance-week")).toContainText("R$ 3.120");
  expect(errors).toEqual([]);
});

test("a KR check-in updates the bar", async ({ page }) => {
  await openGoals(page);
  await page.getByRole("button", { name: "Отметить прогресс: Оплаченные заказы" }).click();
  const sheet = page.getByRole("dialog", { name: "Отметка по ключевому результату" });
  await sheet.getByLabel("Новое значение").fill("8");
  await sheet.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByTestId("objective-o1")).toContainText("8 / 25");
});

test("clicking a task changes its status and a task can be added", async ({ page }) => {
  await openGoals(page);
  const task = page.getByTestId("task-t3");
  await expect(task).toContainText("не начато");
  await task.click();
  await expect(task).toContainText("в работе");
  const owner = page.getByRole("region", { name: "Iurii · владелец" });
  await owner.getByRole("button", { name: "задача" }).click();
  await owner.getByLabel("Новая задача").fill("Позвонить дизайнеру");
  await owner.getByRole("button", { name: "Добавить" }).click();
  await expect(owner).toContainText("Позвонить дизайнеру");
});

test("Карта городов shows the launch rule", async ({ page }) => {
  await openGoals(page);
  await page.getByRole("button", { name: "Карта городов" }).click();
  await expect(page.getByRole("dialog", { name: "Карта городов" })).toContainText("следующий этап");
});

test("the manager sees no finance and no one else's tasks", async ({ page }) => {
  await page.goto("/goals");
  await page.evaluate(() => window.localStorage.setItem("cp:demo-role", "manager"));
  await openGoals(page);
  await expect(page.getByTestId("finance-week")).toHaveCount(0);
  await expect(page.getByTestId("sprint-card")).not.toContainText("R$ 5.640");
  await expect(page.getByTestId("week-tasks")).toContainText("На этой неделе у вас нет задач.");
});

test("?state=empty asks to create a sprint", async ({ page }) => {
  await page.goto("/goals?state=empty");
  await expect(page.getByText("Спринт не настроен.")).toBeVisible();
});
