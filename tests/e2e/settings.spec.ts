import { expect, test, type BrowserContext, type Page } from "./fixtures";

/** A-26: Settings tabs and «ИИ и уведомления». Keys and tokens are write-only. */

// Obviously fake values, built at run time.
const fakeKey = ["fake", "e2e", "key", "0000", "9b1d"].join("-");
const fakeToken = `123456789:${"F".repeat(30)}_x9Zq`;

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

async function openAi(page: Page) {
  await page.goto("/settings/ai");
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screens for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/settings-${name}-${width}.png`, fullPage: true });
}

/** Nothing the page keeps or shows may contain the secret. */
async function expectNoSecret(page: Page, secret: string) {
  expect(await page.content()).not.toContain(secret);
  const stored = await page.evaluate(() =>
    JSON.stringify({ ...window.localStorage, ...window.sessionStorage }),
  );
  expect(stored).not.toContain(secret);
  for (const input of await page.locator('input[type="password"]').all()) await expect(input).toHaveValue("");
}

test("opens on «ИИ и уведомления» with connections, routing and spend", async ({ page }) => {
  const errors = collectErrors(page);
  await openAi(page);
  await expect(page.getByTestId("section-title")).toHaveText("Настройки");
  const tabs = page.getByRole("navigation", { name: "Вкладки настроек" });
  await expect(tabs.getByRole("link", { name: "ИИ и уведомления" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("Изменять может только владелец")).toBeVisible();

  const table = page.getByTestId("ai-connections");
  await expect(table).toContainText("DeepSeek Flash");
  await expect(table).toContainText("••••a91f");
  await expect(table).toContainText("Работает · 880 мс");
  await expect(page.getByTestId("ai-spend")).toHaveText(
    "Расход на ИИ в декабре: R$ 14,20 · дневной лимит на всё: R$ 10",
  );
  const form = page.getByTestId("connection-form");
  await expect(form).toContainText("Подключение · Claude (отчёты)");
  await expect(form.getByLabel("API-ключ")).toHaveAttribute(
    "placeholder",
    "Сохранён ••••7c2e. Введите новый, чтобы заменить",
  );
  await expect(page.getByTestId("notification-rules")).toContainText("тихие часы 21:00–07:00");
  await shoot(page, "ai");
  expect(errors).toEqual([]);
});

test("a new key is kept only as ••••last4 and cleared from the form", async ({ page }) => {
  const errors = collectErrors(page);
  await openAi(page);
  const form = page.getByTestId("connection-form");
  const key = form.getByLabel("API-ключ");
  await expect(key).toHaveAttribute("type", "password");
  await expect(key).toHaveValue("");

  await key.fill(fakeKey);
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(
    page.getByText("Подключение «Claude (отчёты)» сохранено, ключ заменён: ••••9b1d"),
  ).toBeVisible();
  await expect(key).toHaveValue("");
  await expect(key).toHaveAttribute("placeholder", "Сохранён ••••9b1d. Введите новый, чтобы заменить");
  const table = page.getByTestId("ai-connections");
  await expect(table).toContainText("••••9b1d");
  await expect(table).toContainText("Не проверено");
  await expectNoSecret(page, fakeKey);

  await form.getByRole("button", { name: "Проверить подключение" }).click();
  await expect(page.getByTestId("connection-test")).toHaveText("Подключение работает · ответ за 880 мс");
  await expect(table).toContainText("Работает · 880 мс");
  expect(errors).toEqual([]);
});

test("a test result does not carry over to a different key", async ({ page }) => {
  const errors = collectErrors(page);
  await openAi(page);
  const form = page.getByTestId("connection-form");
  const key = form.getByLabel("API-ключ");
  await key.fill(fakeKey);
  await form.getByRole("button", { name: "Проверить подключение" }).click();
  await expect(page.getByTestId("connection-test")).toBeVisible();
  await key.fill(`${fakeKey}-other`);
  await expect(page.getByTestId("connection-test")).toHaveCount(0);
  await form.getByRole("button", { name: "Сохранить" }).click();
  const row = page.getByTestId("ai-connections").getByRole("row", { name: /Claude/ });
  await expect(row).toContainText("Не проверено");
  await expectNoSecret(page, fakeKey);
  expect(errors).toEqual([]);
});

test("adds a connection and changes which model serves what", async ({ page }) => {
  const errors = collectErrors(page);
  await openAi(page);
  await page.getByRole("button", { name: "+ Добавить подключение" }).click();
  const form = page.getByTestId("connection-form");
  await expect(form).toContainText("Новое подключение");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form).toContainText("Введите название");
  await expect(form).toContainText("Введите API-ключ");

  await form.getByLabel("Название").fill("OpenRouter");
  await form.getByLabel("Endpoint").fill("http://openrouter.ai/api/v1");
  await form.getByLabel("Модель").fill("deepseek/deepseek-v4-flash");
  await form.getByLabel("API-ключ").fill(fakeKey);
  await form.getByLabel("Лимит расходов в день").fill("R$ 4");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form).toContainText("Нужен адрес https://");
  await form.getByLabel("Endpoint").fill("https://openrouter.ai/api/v1");
  await form.getByRole("button", { name: "Проверить подключение" }).click();
  await expect(page.getByTestId("connection-test")).toHaveText("Подключение работает · ответ за 520 мс");
  await form.getByRole("button", { name: "Сохранить" }).click();

  const table = page.getByTestId("ai-connections");
  const row = table.getByRole("row", { name: /OpenRouter/ });
  await expect(row).toContainText("••••9b1d");
  await expect(row).toContainText("Работает · 520 мс");
  await expect(form).toContainText("Подключение · OpenRouter");
  await expectNoSecret(page, fakeKey);

  const routes = page.getByTestId("ai-routes");
  await routes.getByLabel("Основная модель: Чат владельца и менеджера").selectOption({ label: "OpenRouter" });
  await routes
    .getByLabel("Запасная модель: Чат владельца и менеджера")
    .selectOption({ label: "запасная DeepSeek Pro" });
  await expect(routes.getByLabel("Основная модель: Чат владельца и менеджера")).toHaveValue(/conn-/);
  await shoot(page, "add");
  expect(errors).toEqual([]);
});

test("Telegram token is write-only and recipients get a link", async ({ page }) => {
  const errors = collectErrors(page);
  await openAi(page);
  const card = page.getByTestId("telegram-card");
  const token = card.getByLabel("Токен бота из @BotFather");
  await expect(token).toHaveAttribute("placeholder", "Сохранён ••••x7Qk. Введите новый, чтобы заменить");
  await expect(card.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await token.fill("not a token");
  await card.getByRole("button", { name: "Сохранить" }).click();
  await expect(card).toContainText("Это не похоже на токен бота");
  await token.fill(fakeToken);
  await card.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Токен бота сохранён: ••••x9Zq")).toBeVisible();
  await expect(token).toHaveValue("");
  await expectNoSecret(page, fakeToken);

  const recipients = card.getByTestId("telegram-recipients");
  await expect(recipients).toContainText("Iurii · владелец");
  await card.getByRole("button", { name: "Подключить: Группа команды" }).click();
  await expect(page.getByText(/https:\/\/t\.me\/casaprumo_demo_bot\?startgroup=demo/)).toBeVisible();
  await expect(recipients).not.toContainText("Не подключена");
  await card.getByRole("button", { name: "Отправить тест" }).click();
  await expect(page.getByText("Прототип: тестовое сообщение не отправлено.", { exact: false })).toBeVisible();
  expect(errors).toEqual([]);
});

test("notification rules change frequency, time and quiet hours", async ({ page }) => {
  const errors = collectErrors(page);
  await openAi(page);
  const rules = page.getByTestId("notification-rules");
  await rules.getByLabel("Как часто: Новый лид").selectOption({ label: "Раз в день" });
  const time = rules.getByLabel("Время: Новый лид");
  await expect(time).toHaveValue("09:00");
  await time.selectOption("06:30");
  await expect(rules.getByRole("row", { name: /Новый лид/ })).toContainText("тихие часы: придёт в 07:00");
  await rules.getByLabel("Конец тихих часов").selectOption("08:00");
  await expect(rules).toContainText("тихие часы 21:00–08:00");
  await expect(rules.getByRole("row", { name: /Новый лид/ })).toContainText("тихие часы: придёт в 08:00");
  await rules.getByLabel("Как часто: Отчёт Planner готов").selectOption({ label: "Раз в неделю" });
  await expect(rules.getByLabel("Время: Отчёт Planner готов")).toHaveValue("mon0730fri1600");

  const traffic = rules.getByLabel("Падение трафика сайта", { exact: true });
  await expect(traffic).not.toBeChecked();
  await traffic.check();
  await expect(traffic).toBeChecked();
  await expect(rules.getByRole("row", { name: /Жалоба клиента/ })).toContainText("срочно");
  await shoot(page, "rules");
  expect(errors).toEqual([]);
});

test("every tab has its screen; unknown tabs are not found", async ({ page }) => {
  await page.goto("/settings/users");
  await expect(page.getByTestId("users-tab")).toBeVisible();
  await expect(page.getByTestId("settings-placeholder")).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "Вкладки настроек" })
    .getByRole("link", { name: "ИИ и уведомления" })
    .click();
  await expect(page).toHaveURL(/\/settings\/ai$/);
  await page.goto("/settings/nope");
  await expect(page.getByText("This page could not be found.")).toBeVisible();
});

test("only the owner opens Settings", async ({ page, context }) => {
  await asRole(context, "manager");
  await page.goto("/settings/ai");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("connection-form")).toHaveCount(0);
});

test("Portuguese labels", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: "http://localhost:3100" }]);
  await openAi(page);
  await expect(page.getByRole("navigation", { name: "Abas das configurações" })).toContainText(
    "IA e notificações",
  );
  await expect(page.getByTestId("notification-rules")).toContainText("Notificações no Telegram");
});
