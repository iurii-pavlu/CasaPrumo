import { expect, test, type Page } from "@playwright/test";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function openMetrics(page: Page) {
  await page.goto("/metrics");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("omtm")).toBeVisible();
}

test("shows the OMTM, funnel, leading indicators and channels from the seed", async ({ page }) => {
  const errors = collectErrors(page);
  await openMetrics(page);
  await expect(page.getByTestId("omtm-value")).toHaveText("36%");
  await expect(page.getByTestId("omtm")).toContainText("2 из 7 · 29%");
  await expect(page.getByTestId("omtm-trend-chart")).toBeVisible();
  await expect(page.getByTestId("alerts")).toContainText("Тревоги · 3 открыты");
  await expect(page.getByTestId("funnel-loss")).toContainText("17 из 31");
  await expect(page.getByTestId("leading")).toContainText("6 мин");
  const total = page.getByTestId("metrics-channels").locator("tfoot tr");
  await expect(total).toContainText("R$ 510");
  await expect(total).toContainText("R$ 3.380");
  await expect(total).toContainText("R$ 128");
  expect(errors).toEqual([]);
});

test("an alert can start an experiment", async ({ page }) => {
  await openMetrics(page);
  await page.getByRole("button", { name: "Создать эксперимент" }).click();
  await expect(page).toHaveURL(/tab=experiments/);
  await expect(page.getByTestId("metrics-tab-experiments")).toBeVisible();
});

test("the chat opens with the metrics question", async ({ page }) => {
  await openMetrics(page);
  await page.keyboard.press("F2");
  await expect(page.getByRole("region", { name: "ИИ-помощник" })).toContainText(
    "Почему вырос CAC в Meta и что делать?",
  );
});

test("plain view shows the trend as a table", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 1024, "keyboard shortcut is desktop-only");
  await openMetrics(page);
  await page.keyboard.press("v");
  const table = page.getByTestId("omtm-trend-table");
  await expect(table).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(12);
  await expect(page.getByTestId("omtm-trend-chart")).toHaveCount(0);
  await page.keyboard.press("v");
  await expect(page.getByTestId("omtm-trend-chart")).toBeVisible();
});
