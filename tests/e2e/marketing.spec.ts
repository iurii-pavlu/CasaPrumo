import { expect, test, type Page } from "@playwright/test";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function openMarketing(page: Page) {
  await page.goto("/marketing");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("city-card")).toBeVisible();
}

test("shows the mockup numbers for Blumenau and keeps the city across sections", async ({ page }) => {
  const errors = collectErrors(page);
  await openMarketing(page);
  await expect(page.getByTestId("marketing-period")).toHaveText("Прошлая неделя · 30/11–06/12");
  await expect(page.getByTestId("city-leads")).toHaveText("14");

  await page.getByRole("button", { name: "Блуменау", exact: true }).click();
  await expect(page.getByTestId("city-leads")).toHaveText("9");
  await expect(page.getByTestId("city-cac")).toHaveText("R$ 100");
  const total = page.getByTestId("channels-table").locator("tfoot tr");
  await expect(total).toContainText("Итого, Блуменау");
  await expect(total).toContainText("R$ 2.535");
  await expect(total).toContainText("8,5");

  await page.goto("/goals");
  await page.goto("/marketing");
  await expect(page.getByRole("button", { name: "Блуменау", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("city-leads")).toHaveText("9");
  expect(errors).toEqual([]);
});

test("an event opens its record", async ({ page }) => {
  await openMarketing(page);
  await page.getByRole("button", { name: "Открыть заявку" }).click();
  const record = page.getByTestId("event-record");
  await expect(page.getByRole("dialog", { name: "Заявка · Marcos" })).toBeVisible();
  await expect(record).toContainText("Meta Ads · IG03");
  await expect(record).toContainText("+55 47 9····-4410");
});

test("a paid channel drills down to its campaigns", async ({ page }) => {
  await openMarketing(page);
  await page.getByRole("button", { name: "Meta Ads (Instagram, Facebook)" }).click();
  const campaigns = page.getByTestId("campaigns-table");
  await expect(campaigns).toBeVisible();
  await expect(campaigns).toContainText("IG03");
  await expect(campaigns).toContainText("IG04");
  await expect(campaigns).not.toContainText("GA01");
  await page.getByRole("button", { name: "Канал: Meta Ads (Instagram, Facebook)" }).click();
  await expect(campaigns).toContainText("GA01");
});

test("the chat opens with the marketing question", async ({ page }) => {
  await openMarketing(page);
  await page.keyboard.press("F2");
  const chat = page.getByRole("region", { name: "ИИ-помощник" });
  await expect(chat).toContainText("Почему у Google Ads ROAS 0?");
});
