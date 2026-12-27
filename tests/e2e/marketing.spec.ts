import { expect, test, type Page } from "./fixtures";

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

/** Saved under test-results/screens for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c01-${name}-${width}.png`, fullPage: true });
}

test("a new campaign gets its code and both links, then closes (C-01)", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const errors = collectErrors(page);
  await openMarketing(page);
  await page.getByRole("tab", { name: "Кампании" }).click();
  await shoot(page, "list");

  await page.getByTestId("add-campaign").click();
  const form = page.getByTestId("new-campaign-form");
  // The next free code of the channel, closed campaigns included.
  await expect(form.getByLabel("Код")).toHaveValue("IG05");
  await form.getByLabel("Канал").selectOption("google_ads");
  await expect(form.getByLabel("Код")).toHaveValue("GA03");
  await form.getByRole("button", { name: "Создать кампанию" }).click();
  await expect(form.getByText("Укажите название")).toBeVisible();
  await form.getByLabel("Название").fill("Suporte de TV · Pesquisa");
  await form.getByLabel("Подрядчик").selectOption({ label: "Фрилансер по рекламе" });
  await shoot(page, "form");
  await form.getByRole("button", { name: "Создать кампанию" }).click();

  const sheet = page.getByTestId("campaign-sheet");
  const wa = "https://wa.me/5547900000000?text=Ol%C3%A1!%20Quero%20um%20or%C3%A7amento%20%28GA03%29";
  await expect(sheet.getByTestId("campaign-wa-link")).toHaveText(wa);
  await sheet.getByRole("button", { name: "Скопировать" }).click();
  await expect(page.getByText("Ссылка скопирована")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(wa);
  await sheet.getByLabel("Адрес страницы сайта").fill("casaprumo.example/tv");
  await expect(sheet.getByTestId("campaign-utm-link")).toHaveText(
    "https://casaprumo.example/tv?utm_source=google&utm_medium=cpc&utm_campaign=GA03",
  );
  await shoot(page, "links");

  await sheet.getByRole("button", { name: "Закрыть кампанию" }).click();
  await expect(sheet.getByRole("button", { name: "Открыть снова" })).toBeVisible();
  await page.keyboard.press("Escape");
  const row = page.getByTestId("campaigns-table").getByRole("row").filter({ hasText: "GA03" });
  await expect(row).toContainText("Закрыта");
  expect(errors).toEqual([]);
});
