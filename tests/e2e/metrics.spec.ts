import { expect, test, type Page } from "./fixtures";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

/** Saved under test-results/screens for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string, task = "c07", fullPage = true) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/${task}-${name}-${width}.png`, fullPage });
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

test("every metrics tab renders with seed data", async ({ page }) => {
  const errors = collectErrors(page);
  await openMetrics(page);
  await expect(page.getByTestId("ai-visibility")).toContainText("0 из 56 ответов");
  await expect(page.getByTestId("unit-economics")).toContainText("R$ 357 · 44%");
  await expect(page.getByTestId("data-sources")).toContainText("ждём доступ к API");
  await expect(page.getByTestId("source-meta")).toContainText("сегодня 06:00");
  await expect(page.getByTestId("data-sources")).not.toContainText("проверьте");

  const tabs = [
    ["Каналы", "metrics-tab-channels", "R$ 3.380"],
    ["Юнит-экономика", "metrics-tab-unit", "Мастер, 40%"],
    ["Тревоги и пороги", "metrics-tab-alerts", "Ваши пороги"],
    ["Эксперименты", "metrics-tab-experiments", "Смета в течение часа по шаблону"],
  ] as const;
  for (const [name, testId, text] of tabs) {
    await page.getByRole("tab", { name }).click();
    await expect(page.getByTestId(testId)).toContainText(text);
  }
  expect(errors).toEqual([]);
});

test("unit economics: CAC with the orders behind it, and margin ÷ CAC (C-07)", async ({ page }) => {
  await page.goto("/metrics?tab=unit");
  const unit = page.getByTestId("metrics-tab-unit").getByTestId("unit-economics");
  await expect(unit).toContainText("R$ 893 ÷ 7 оплаченных заказов · мало данных");
  await expect(unit).toContainText("R$ 630 ÷ 3 оплаченных заказа · мало данных · лимит R$ 150");
  await expect(unit).toContainText("1,7×, норма от 3×");
  // Spend without a paid order: no CAC, and no ratio.
  await expect(unit).toContainText("R$ 263 ÷ 0 оплаченных заказов");
  await expect(unit).not.toContainText("÷ CAC Google Ads");
  await shoot(page, "unit");
  await page.goto("/metrics?tab=channels");
  const channels = page.getByTestId("metrics-tab-channels").getByTestId("metrics-channels");
  await expect(channels).toContainText("Серым: мало данных");
  await shoot(page, "channels");
});

test("a threshold can be edited locally", async ({ page }) => {
  await page.goto("/metrics?tab=alerts");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("threshold-cacMeta")).toHaveText("R$ 150");
  await page.getByRole("button", { name: "Изменить порог: CAC Meta Ads выше" }).click();
  const dialog = page.getByRole("dialog", { name: "CAC Meta Ads выше" });
  await dialog.getByLabel("Сумма, R$").fill("180");
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByTestId("threshold-cacMeta")).toHaveText("R$ 180");
});

test("the experiment of the week can be launched", async ({ page }) => {
  await openMetrics(page);
  const card = page.getByTestId("experiment-exp-direct-photo");
  await expect(card).toContainText("черновик ИИ");
  await card.getByRole("button", { name: "Запустить эксперимент" }).click();
  await expect(card).toContainText("идёт");
  await page.getByRole("tab", { name: "Эксперименты" }).click();
  await expect(
    page.getByTestId("metrics-tab-experiments").getByTestId("experiment-exp-direct-photo"),
  ).toContainText("идёт");
});

test("AI visibility lists who is recommended instead", async ({ page }) => {
  await openMetrics(page);
  await page.getByTestId("ai-visibility").getByRole("button", { name: "Список" }).click();
  await expect(page.getByTestId("ai-drawer")).toContainText("Cortinas Exemplo A");
});

test("«Как считается» explains the numbers of every tab (C-11)", async ({ page }) => {
  const errors = collectErrors(page);
  const drawer = page.getByRole("dialog");
  const ask = async (testId: string, name: string, ...texts: string[]) => {
    await page
      .getByTestId(testId)
      .getByRole("button", { name: `Как считается: ${name}`, exact: true })
      .first()
      .click();
    for (const text of texts) await expect(drawer).toContainText(text);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
  };

  await openMetrics(page);
  await ask("omtm", "Заявка → согласованная смета", "÷ заявки за тот же период", "от 25%", "от 10 случаев");
  // A step and its share together, with what this card counts differently.
  await ask("funnel", "Оплаченные заказы", "Согласовано → оплачено", "последние 7 суток");
  await ask("leading", "Пунктуальность", "15 минут", "показывают пример, а не ваши данные");
  await ask("ai-visibility", "Ответы ИИ, где называют Casa Prumo", "ещё не считает");

  // Every step, tile and figure column has its button.
  await expect(page.getByTestId("funnel").getByRole("button", { name: /^Как считается/ })).toHaveCount(6);
  await expect(page.getByTestId("leading").getByRole("button", { name: /^Как считается/ })).toHaveCount(6);

  await page.goto("/metrics?tab=channels");
  await page.waitForLoadState("networkidle");
  const channels = page.getByTestId("metrics-channels");
  await expect(channels.getByRole("button", { name: /^Как считается/ })).toHaveCount(8);
  await shoot(page, "channels", "c11");
  await channels.getByRole("button", { name: "Как считается: CAC, цена клиента" }).click();
  await expect(drawer).toContainText("оплаченные заказы за тот же период");
  await expect(drawer).toContainText("меньше");
  await page.waitForTimeout(600); // the drawer slides in
  await shoot(page, "cac", "c11", false);
  await page.keyboard.press("Escape");

  await page.goto("/metrics?tab=unit");
  await page.waitForLoadState("networkidle");
  // The parts of the margin, then the margin itself with its share.
  const margin = page
    .getByTestId("metrics-tab-unit")
    .getByRole("button", { name: "Как считается: Маржа заказа" });
  await expect(margin).toHaveCount(5);
  await margin.last().click();
  await expect(drawer).toContainText("Реклама не вычитается");
  await expect(drawer).toContainText("Маржа заказа, %");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await ask("metrics-tab-unit", "Средний чек", "от R$ 750");
  await shoot(page, "unit", "c11");

  await page.goto("/metrics?tab=alerts");
  await page.waitForLoadState("networkidle");
  await ask("thresholds", "Первый ответ клиенту, медиана", "ещё не считает", "Порог задаёте вы");
  expect(errors).toEqual([]);
});

test("a share of fewer than 10 cases is grey and says so (C-11, BACKEND §20.1)", async ({ page }) => {
  await openMetrics(page);
  const funnel = page.getByTestId("funnel");
  // 4 of 5 agreed quotes and 3 of 4 paid orders; the steps before stand on 14 leads and more.
  await expect(funnel.locator("[data-few]")).toHaveCount(2);
  await expect(funnel).toContainText("80% от согласованных · мало данных");
  await expect(funnel).not.toContainText("36% от заявок · мало данных");
  await expect(page.getByTestId("omtm")).toContainText("Серым: мало данных, меньше 10 заявок");
  await expect(page.getByTestId("leading")).toContainText("3 из 9 диалогов · мало данных");
  await shoot(page, "few", "c11");
  await page.goto("/metrics?tab=channels");
  await expect(page.getByTestId("metrics-channels")).toContainText("Заявка → согласовано");
});

test("a manager in the demo sees no margin and no explanation of it (C-11)", async ({ page, context }) => {
  await context.addInitScript(() => window.localStorage.setItem("cp:demo-role", "manager"));
  await page.goto("/metrics?tab=unit");
  const unit = page.getByTestId("metrics-tab-unit").getByTestId("unit-economics");
  await expect(unit).toContainText("Маржу заказа видит только владелец");
  await expect(unit).not.toContainText("R$ 357");
  await expect(unit.getByRole("button", { name: /^Как считается: Маржа/ })).toHaveCount(0);
  await expect(unit.getByRole("button", { name: /^Как считается: CAC/ }).first()).toBeVisible();
  await shoot(page, "manager", "c11");
});
