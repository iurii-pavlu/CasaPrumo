import { expect, test, type Page } from "@playwright/test";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function openJobs(page: Page, path = "/jobs") {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("jobs-screen")).toBeVisible();
}

async function openJob(page: Page, id: string) {
  await page.goto(`/jobs/${id}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("job-detail")).toBeVisible();
}

test("shows the week load that Metrics shows and today's jobs", async ({ page }) => {
  const errors = collectErrors(page);
  await openJobs(page);
  const load = page.getByTestId("jobs-kpi-load");
  await expect(load).toContainText("72%");
  await expect(load).toContainText("13 из 18 слотов");
  await expect(page.getByTestId("jobs-kpi-today")).toContainText("оплачено 1 · в работе 1");
  await expect(page.getByTestId("jobs-kpi-pix")).toContainText("R$ 840");
  await expect(page.getByTestId("jobs-kpi-access")).toContainText("3");
  await expect(page.getByTestId("jobs-week")).toHaveText("Неделя 07/12–12/12");
  expect(errors).toEqual([]);
});

test.describe("desktop week grid", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1024, "the week grid is for desktops");

  test("lists 13 jobs and follows the city tabs", async ({ page }) => {
    await openJobs(page);
    const grid = page.getByTestId("week-grid");
    await expect(grid.getByTestId("job-chip")).toHaveCount(13);
    await expect(grid.getByTestId("week-day").first()).toContainText("3 из 3");
    await page.getByRole("button", { name: "Блуменау", exact: true }).click();
    await expect(grid.getByTestId("job-chip")).toHaveCount(4);
    await expect(grid).toContainText("Свободно");
  });

  test("opens a finished job with its times, Pix and review", async ({ page }) => {
    const errors = collectErrors(page);
    await openJobs(page);
    await page
      .getByTestId("week-grid")
      .getByRole("link", { name: /Beatriz/ })
      .click();
    await expect(page).toHaveURL(/\/jobs\/j-0147$/);
    await expect(page.getByTestId("section-title")).toHaveText("Монтажи");
    await expect(page.getByRole("heading", { name: "#0147 · Beatriz" })).toBeVisible();
    await expect(page.getByTestId("job-started")).toHaveText("09:02");
    await expect(page.getByTestId("job-duration")).toHaveText("2 ч 10 мин");
    await expect(page.getByTestId("job-pix")).toHaveText("Получен в 11:15");
    await expect(page.getByTestId("job-review")).toHaveText("Отправлена в 13:15");
    await expect(page.getByTestId("photos-after")).toHaveText("После · 4");
    await expect(page.getByTestId("job-consumables")).toContainText("Дюбели Fischer Duopower 6 мм");
    await expect(page.getByRole("button", { name: "Перенести" })).toBeDisabled();
    expect(errors).toEqual([]);
  });
});

test.describe("phone day list", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) >= 1024, "phones show one day at a time");

  test("starts on today and switches days", async ({ page }) => {
    await openJobs(page);
    const list = page.getByTestId("day-list");
    await expect(list.getByTestId("day-job")).toHaveCount(3);
    await expect(list.getByTestId("day-summary")).toHaveText("3 монтажа · 0 свободных слотов");
    await list.getByTestId("day-tab").nth(5).click();
    await expect(list.getByTestId("day-job")).toHaveCount(2);
    await expect(list.getByTestId("day-job").first()).toContainText("Bruno");
  });
});

test("moves a planned job to a free slot and keeps it", async ({ page }) => {
  const errors = collectErrors(page);
  await openJob(page, "j-0132");
  await expect(page.getByTestId("job-when")).toContainText("Вт 08/12 · 09:30");
  await page.getByRole("button", { name: "Перенести" }).click();
  const dialog = page.getByRole("dialog", { name: "Перенести #0132" });
  await dialog.getByLabel("Сб 12/12, 16:30").check();
  await dialog.getByRole("button", { name: "Перенести" }).click();
  await expect(page.getByText("#0132 перенесён на Сб 12/12, 16:30")).toBeVisible();
  await expect(page.getByTestId("job-when")).toContainText("Сб 12/12 · 16:30");
  await page.reload();
  await expect(page.getByTestId("job-when")).toContainText("Сб 12/12 · 16:30");
  expect(errors).toEqual([]);
});

test("the reassign dialog says there is one installer", async ({ page }) => {
  await openJob(page, "j-0145");
  await page.getByRole("button", { name: "Сменить мастера" }).click();
  const dialog = page.getByRole("dialog", { name: "Мастер для #0145" });
  await expect(dialog.getByLabel("Мастер 1")).toBeChecked();
  await expect(dialog).toContainText("Других мастеров пока нет");
  await expect(dialog.getByRole("button", { name: "Назначить" })).toBeDisabled();
});

test("the stock tab says when it comes", async ({ page }) => {
  await openJobs(page, "/jobs?tab=stock");
  await expect(page.getByTestId("stock-soon")).toContainText("A-22b");
});

test("saves screenshots of the schedule and a job card for the PR", async ({ page }, testInfo) => {
  const dir = "test-results/screens";
  const width = testInfo.project.name.replace(/\D/g, "");
  await openJobs(page);
  await page.screenshot({ path: `${dir}/a22a-jobs-${width}.png`, fullPage: true });
  await openJob(page, "j-0147");
  await page.screenshot({ path: `${dir}/a22a-job-0147-${width}.png`, fullPage: true });
});
