import { expect, test, type Page } from "./fixtures";

const sections = [
  ["Домой", "Сводка", "/home"],
  ["Цели", "Цели и задачи", "/goals"],
  ["Заказы", "Заказы и клиенты", "/orders"],
  ["Монтажи", "Монтажи", "/jobs"],
  ["Финансы", "Финансы", "/finance"],
  ["Команда", "Команда", "/team"],
  ["Маркетинг", "Маркетинг", "/marketing"],
  ["Метрики", "Метрики", "/metrics"],
  ["Соцсети", "Соцсети", "/social"],
  ["Партнёры", "Партнёры", "/partners"],
  ["Рассылки", "Рассылки", "/mailing"],
  ["Отчёты", "Отчёты и журнал", "/reports"],
] as const;

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

test("opens Home in the shell with the demo header numbers", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/");
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId("section-title")).toHaveText("Сводка");
  const cash = page.getByLabel("Касса", { exact: true });
  await expect(cash).toContainText("R$ 8.430");
  await expect(cash).toContainText("+R$ 980");
  expect(errors).toEqual([]);
});

test("the dock navigates to every section", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 768, "phones use the bottom bar");
  await page.goto("/goals");
  const dock = page.getByRole("navigation", { name: "Разделы" });
  for (const [label, title, path] of sections) {
    await dock.getByRole("link", { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByTestId("section-title")).toHaveText(title);
  }
});

test("the gear opens Settings", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 768, "phones open Settings from Ещё");
  await page.goto("/goals");
  await page.getByRole("link", { name: "Настройки" }).click();
  await expect(page.getByTestId("section-title")).toHaveText("Настройки");
});

test("switches to Portuguese and keeps it", async ({ page }) => {
  await page.goto("/orders");
  await page.getByRole("button", { name: "PT", exact: true }).click();
  await expect(page.getByTestId("section-title")).toHaveText("Pedidos e clientes");
  await page.reload();
  await expect(page.getByTestId("section-title")).toHaveText("Pedidos e clientes");
});

test("the chat answers per screen, with chips and a close button", async ({ page }) => {
  await page.goto("/orders");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Обсудить цифры" }).click();
  const chat = page.getByRole("region", { name: "ИИ-помощник" });
  await expect(chat).toBeVisible();
  await expect(page.getByTestId("chat-context")).toContainText("Заказы и клиенты");
  await expect(chat).toContainText("Ana Ribeiro, R$ 1.180");
  await chat.getByRole("button", { name: "Почему теряем заказы" }).click();
  await expect(chat).toContainText("«дорого»");
  await chat.getByRole("button", { name: "Закрыть" }).click();
  await expect(chat).toBeHidden();
});

test("Discuss with AI opens the chat with the topic", async ({ page }) => {
  await page.goto("/finance");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Обсудить с ИИ: Финансы" }).click();
  const chat = page.getByRole("region", { name: "ИИ-помощник" });
  await expect(chat).toContainText("Обсудить: Финансы");
  await expect(chat).toContainText("В прототипе я показываю готовый ответ");
});

test.describe("desktop keyboard and plain view", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 768, "footer and map are desktop-only");

  test("F2 toggles chat, Esc closes it and then returns Home", async ({ page }) => {
    await page.goto("/metrics");
    await page.waitForLoadState("networkidle");
    await page.keyboard.press("F2");
    await expect(page.getByRole("region", { name: "ИИ-помощник" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("region", { name: "ИИ-помощник" })).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/home$/);
  });

  test("V turns on plain view without the map and remembers it", async ({ page }) => {
    await page.goto("/goals");
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("map-background")).toHaveCount(1);
    await page.keyboard.press("v");
    await expect(page.getByTestId("map-background")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("map-background")).toHaveCount(0);
  });

  test("F1 shows the shortcuts", async ({ page }) => {
    await page.goto("/goals");
    await page.waitForLoadState("networkidle");
    await page.keyboard.press("F1");
    await expect(page.getByRole("dialog", { name: "Горячие клавиши" })).toBeVisible();
  });
});

test.describe("phone navigation and roles", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) >= 768, "phone layout only");

  async function switchRole(page: Page, role: string) {
    await page.getByRole("button", { name: "Ещё" }).click();
    await page.getByRole("group", { name: "Демо: смотреть как" }).getByRole("button", { name: role }).click();
  }

  function bottomBar(page: Page) {
    return page.getByRole("navigation", { name: "Нижняя навигация" });
  }

  test("the bottom bar shows Home, four sections and Ещё holds the rest", async ({ page }) => {
    await page.goto("/goals");
    await page.waitForLoadState("networkidle");
    for (const label of ["Домой", "Цели", "Заказы", "Монтажи", "Финансы", "Ещё"]) {
      await expect(bottomBar(page).getByText(label, { exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "Ещё" }).click();
    await page.getByRole("dialog").getByRole("link", { name: "Метрики" }).click();
    await expect(page.getByTestId("section-title")).toHaveText("Метрики");
  });

  test("the manager does not see Finance, cash or Settings", async ({ page }) => {
    await page.goto("/goals");
    await page.waitForLoadState("networkidle");
    await switchRole(page, "Менеджер");
    await expect(bottomBar(page).getByText("Финансы", { exact: true })).toHaveCount(0);
    await expect(page.getByText("R$ 8.430")).toHaveCount(0);
    await page.goto("/finance");
    await expect(page.getByTestId("no-access")).toBeVisible();
  });

  test("the accountant sees only Finance and Reports", async ({ page }) => {
    await page.goto("/goals");
    await page.waitForLoadState("networkidle");
    await switchRole(page, "Бухгалтер");
    await expect(page).toHaveURL(/\/finance$/);
    await expect(bottomBar(page).getByText("Финансы", { exact: true })).toBeVisible();
    await expect(bottomBar(page).getByText("Цели", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Ещё" }).click();
    await expect(page.getByRole("dialog").getByRole("link", { name: "Отчёты" })).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("link", { name: "Метрики" })).toHaveCount(0);
  });

  test("the contractor sees the own panel and Goals only", async ({ page }) => {
    await page.goto("/goals");
    await page.waitForLoadState("networkidle");
    await switchRole(page, "Подрядчик · реклама");
    await expect(page).toHaveURL(/\/partner-panel$/);
    await expect(bottomBar(page).getByText("Моя панель", { exact: true })).toBeVisible();
    await expect(bottomBar(page).getByText("Цели", { exact: true })).toBeVisible();
    await expect(bottomBar(page).getByText("Заказы", { exact: true })).toHaveCount(0);
  });

  test("the installer goes to the phone app", async ({ page }) => {
    await page.goto("/goals");
    await page.waitForLoadState("networkidle");
    await switchRole(page, "Монтажник");
    await expect(page).toHaveURL(/\/m$/);
  });
});

test("serves the PWA manifest and icons", async ({ page, request }) => {
  const manifest = await request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  const body = await manifest.json();
  expect(body).toMatchObject({ name: "Casa Prumo", display: "standalone", start_url: "/home" });
  for (const icon of body.icons as { src: string }[]) {
    expect((await request.get(icon.src)).ok(), icon.src).toBe(true);
  }
  await page.goto("/goals");
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
});
