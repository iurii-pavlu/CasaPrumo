import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/** A-28b: Settings → «Пользователи и права» and «Интеграции». */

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

async function open(page: Page, tab: "users" | "integrations") {
  await page.goto(`/settings/${tab}`);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screens for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/settings-${name}-${width}.png`, fullPage: true });
}

test("users, the permission matrix and devices", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "users");
  const tabs = page.getByRole("navigation", { name: "Вкладки настроек" });
  await expect(tabs.getByRole("link", { name: "Пользователи и права" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  const list = page.getByTestId("users-list");
  await expect(list).toContainText("Пользователи · 5");
  await expect(page.getByTestId("user-owner")).toContainText("Это вы");
  await expect(page.getByTestId("user-owner")).toContainText("Включена");
  await expect(page.getByTestId("user-installer-1")).toContainText("Мастер 1");
  await expect(page.getByTestId("user-installer-1")).toContainText("Не обязательна");
  await expect(page.getByTestId("user-owner").getByRole("button", { name: "Отключить" })).toHaveCount(0);

  const matrix = page.getByTestId("permission-matrix");
  await expect(page.getByTestId("matrix-finance-accountant").locator("[aria-label]").first()).toHaveAttribute(
    "aria-label",
    "Просмотр, Экспорт",
  );
  await expect(page.getByTestId("matrix-finance-accountant")).toContainText("чтение и выгрузка");
  await expect(page.getByTestId("matrix-orders-manager")).toContainText("без маржи");
  await expect(page.getByTestId("matrix-settings-manager").locator("[aria-label]").first()).toHaveAttribute(
    "aria-label",
    "Нет доступа",
  );
  await expect(page.getByTestId("matrix-partner-panel-contractor")).toContainText("только свои кампании");
  await expect(page.getByTestId("matrix-social-contractor")).toContainText("только свои публикации");
  await expect(
    page.getByTestId("matrix-partner-panel-manager").locator("[aria-label]").first(),
  ).toHaveAttribute("aria-label", "Нет доступа");
  await expect(matrix.getByRole("row")).toHaveCount(14);

  await expect(page.getByTestId("users-devices")).toContainText("Устройства · 6");
  await expect(page.getByTestId("device-dev-owner-pc")).toContainText("Это устройство");
  await shoot(page, "users");
  expect(errors).toEqual([]);
});

test("invite checks the form and adds an invited user", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "users");
  await page.getByRole("button", { name: "+ Пригласить" }).click();
  const form = page.getByTestId("invite-form");
  await form.getByRole("button", { name: "Пригласить" }).click();
  await expect(form).toContainText("Впишите имя");
  await expect(form).toContainText("Выберите роль");

  await form.getByLabel("Имя").fill("Ana Gerente");
  await form.getByLabel("E-mail").fill("mestre@casaprumo.example");
  await form.getByLabel("Роль").selectOption({ label: "Менеджер" });
  await form.getByLabel("Должность").fill("Gerente comercial");
  await expect(form).toContainText("2FA обязательна");
  await form.getByRole("button", { name: "Пригласить" }).click();
  await expect(form).toContainText("Этот e-mail уже есть в списке");

  await form.getByLabel("E-mail").fill("gerente@casaprumo.example");
  await form.getByRole("button", { name: "Пригласить" }).click();
  await expect(page.getByText("Приглашение для gerente@casaprumo.example готово")).toBeVisible();
  await expect(page.getByTestId("users-list")).toContainText("Пользователи · 6");
  const row = page.getByTestId("users-list").locator("li", { hasText: "Ana Gerente" });
  await expect(row).toContainText("Приглашён");
  await expect(row).toContainText("Обязательна, не включена");
  await expect(row).toContainText("ещё не входил");
  expect(errors).toEqual([]);
});

test("deactivate asks first, closes access and devices, and can be undone", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "users");
  const row = page.getByTestId("user-installer-1");
  await row.getByRole("button", { name: "Отключить" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Отключить Мастер 1?");
  await dialog.getByRole("button", { name: "Отключить" }).click();
  await expect(row).toContainText("Отключён");
  await expect(page.getByTestId("device-dev-installer-phone")).toHaveCount(0);
  await expect(page.getByTestId("users-devices")).toContainText("Устройства · 5");
  await expect(page.getByTestId("users-list")).toContainText("Пользователи · 5");

  await row.getByRole("button", { name: "Включить снова" }).click();
  await expect(row).toContainText("Активен");

  await page
    .getByTestId("device-dev-owner-phone")
    .getByRole("button", { name: "Выйти на устройстве" })
    .click();
  await expect(page.getByTestId("device-dev-owner-phone")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("integrations show env names and no secret field", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "integrations");
  const tab = page.getByTestId("integrations-tab");
  await expect(tab).toContainText("Интеграции · 9");
  for (const id of [
    "inter",
    "meta",
    "googleAds",
    "ga4",
    "googleBusiness",
    "manychat",
    "tiktok",
    "youtube",
    "smtp",
  ]) {
    await expect(page.getByTestId(`integration-${id}-status`)).toHaveText("Мок · ждёт ключи");
  }
  await expect(page.getByTestId("integration-inter")).toContainText("INTER_CLIENT_SECRET");
  await expect(page.getByTestId("integration-smtp")).toContainText("SMTP_PASSWORD");
  await expect(tab.locator("input, textarea, select")).toHaveCount(0);
  await tab.getByRole("link", { name: "Открыть «ИИ и уведомления»" }).click();
  await expect(page).toHaveURL(/\/settings\/ai$/);

  await page.goto("/settings/integrations");
  await shoot(page, "integrations");
  expect(errors).toEqual([]);
});

test("Portuguese texts on both tabs", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: "http://localhost:3100" }]);
  await open(page, "users");
  await expect(page.getByTestId("users-list")).toContainText("Usuários · 5");
  await expect(page.getByTestId("permission-matrix")).toContainText("Quem vê, altera e exporta o quê");
  await open(page, "integrations");
  await expect(page.getByTestId("integration-inter-status")).toHaveText("Mock · aguardando chaves");
});

test("only the owner sees users and integrations", async ({ page, context }) => {
  await asRole(context, "manager");
  await page.goto("/settings/users");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("users-list")).toHaveCount(0);
  await page.goto("/settings/integrations");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("integrations-tab")).toHaveCount(0);
});
