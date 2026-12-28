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

test("a campaign opens its figures of the week, the site card its visits (C-12)", async ({ page }) => {
  const errors = collectErrors(page);
  await openMarketing(page);
  const shot = (name: string) =>
    page.screenshot({
      path: `test-results/screens/c12-${name}-${page.viewportSize()?.width ?? 0}.png`,
      fullPage: true,
    });
  await expect(page.getByTestId("city-to-quote")).toHaveText("36% · 5 из 14");
  // Fewer than 10 paid orders: the same grey as on Metrics, in the card, the rows and the total.
  const grey = "[data-below-min-n]";
  await expect(page.getByTestId("city-cac").locator(grey)).toHaveText("R$ 100");
  await expect(page.getByTestId("city-ticket").locator(grey)).toHaveText("R$ 812");
  await expect(page.getByTestId("city-few")).toContainText("Оплаченных заказов: 6");
  await expect(page.getByTestId("channels-table").locator(`tfoot ${grey}`)).toHaveText(["R$ 100", "8,1"]);
  await expect(page.getByTestId("city-card")).toContainText("Визиты360");
  await shot("screen");
  await page.getByRole("tab", { name: "Кампании" }).click();
  await page.getByRole("button", { name: "Открыть ссылки кампании IG03" }).click();
  const figures = page.getByTestId("campaign-figures");
  await expect(figures).toContainText("Прошлая неделя · 30/11–06/12");
  for (const fact of ["РасходR$ 120", "Лиды3", "Сметы1", "Заказы1", "ВыручкаR$ 980", "CACR$ 120", "ROAS8,2"])
    await expect(figures).toContainText(fact);
  await expect(figures.locator(grey)).toHaveText(["R$ 120", "8,2"]);
  await shot("campaign");
  expect(errors).toEqual([]);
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

async function shootC04(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/c04-${name}-${width}.png`, fullPage: true });
}

/** An invented export of Meta Ads Manager. */
const metaCsv = (rows: string[]) => ({
  name: "campanhas.csv",
  mimeType: "text/csv",
  buffer: Buffer.from(
    ["Campaign name,Day,Amount spent (BRL),Impressions,Link clicks", ...rows].join("\n"),
    "utf8",
  ),
});

test("ad spend is typed for a day and imported from a CSV (C-04)", async ({ page }) => {
  const errors = collectErrors(page);
  await openMarketing(page);
  await page.getByRole("tab", { name: "Кампании" }).click();
  const table = page.getByTestId("campaigns-table");
  const row = (code: string) => table.getByRole("row").filter({ hasText: code });
  await expect(page.getByTestId("spend-fresh")).toContainText(
    "Meta Ads: вручную, внесено 06/12, данные по 06/12",
  );
  await expect(row("IG03")).toContainText("R$ 120");

  // A day that is already there opens with its amount and is replaced, not added to.
  await page.getByTestId("add-spend").click();
  const form = page.getByTestId("spend-form");
  await form.getByLabel("Кампания").selectOption({ label: "IG03 · Cortineiro embutido · Reels" });
  await form.getByLabel("День").fill("2026-12-06");
  await expect(form.getByLabel("Расход, R$")).toHaveValue("17,16");
  await expect(form.getByTestId("spend-saved-now")).toContainText("R$ 17,16 (вручную)");
  await form.getByLabel("Расход, R$").fill("-3");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form.getByText("Проверьте значение")).toBeVisible();
  await form.getByLabel("Расход, R$").fill("30");
  await shootC04(page, "form");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Расход IG03 сохранён")).toBeVisible();
  // The next running campaign, the same day.
  await expect(form.getByLabel("День")).toHaveValue("2026-12-06");
  await expect(form.getByTestId("spend-saved-now")).toContainText("R$ 34,32");
  await page.keyboard.press("Escape");
  await expect(row("IG03")).toContainText("R$ 133");

  await page.getByTestId("import-spend-open").click();
  const sheet = page.getByTestId("import-spend");
  const check = sheet.getByRole("button", { name: "Проверить" });
  // One unreadable amount stops the whole file.
  await sheet
    .getByLabel("Файл CSV")
    .setInputFiles(metaCsv(["IG02 Cortinas,2026-12-06,20.00,900,14", "IG02 Cortinas,2026-12-07,abc,1,1"]));
  await expect(sheet.getByTestId("import-problems")).toContainText("Строка 3: сумма «abc»");
  await expect(check).toBeDisabled();
  await sheet
    .getByLabel("Файл CSV")
    .setInputFiles(
      metaCsv([
        "IG02 Cortinas,2026-12-06,20.00,900,14",
        "IG02 Cortinas,2026-12-07,10.00,500,9",
        "Teste antigo,2026-12-07,5.50,100,1",
      ]),
    );
  await expect(sheet.getByLabel("Кампания панели для «IG02 Cortinas»")).toHaveValue("IG02");
  await expect(sheet.getByTestId("import-summary")).toContainText("К загрузке дней: 2");
  await expect(sheet.getByTestId("import-summary")).toContainText("Не загрузятся кампании: 1, R$ 5,50");
  await check.click();
  await expect(sheet.getByTestId("import-plan")).toContainText("Новых дней: 1, изменятся: 1");
  await expect(sheet.getByTestId("import-plan")).toContainText("IG02 · 06/12/2026: R$ 12,90 → R$ 20,00");
  await shootC04(page, "import");
  await sheet.getByRole("button", { name: "Загрузить", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row("IG02")).toContainText("R$ 107");
  await expect(page.getByTestId("spend-fresh")).toContainText("Meta Ads: из CSV");
  await shootC04(page, "list");

  await row("IG02").getByRole("button").click();
  const days = page.getByTestId("campaign-spend");
  await expect(days.getByRole("listitem").first()).toContainText("07/12/2026");
  await days.scrollIntoViewIfNeeded();
  await shootC04(page, "days");
  await days.getByRole("button", { name: "Исправить расход за 07/12/2026" }).click();
  await expect(form.getByLabel("Расход, R$")).toHaveValue("10,00");
  expect(errors).toEqual([]);
});
