import { expect, test, type Page } from "@playwright/test";

/** A-20: Orders → Клиенты (S-05), segments builder and LGPD actions. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function openClients(page: Page) {
  await page.goto("/orders?tab=clients");
  await expect(page.getByTestId("clients-tab")).toBeVisible();
}

async function showFilters(page: Page) {
  const toggle = page.getByRole("button", { name: /^Фильтры/ });
  if (await toggle.isVisible()) await toggle.click();
}

test("all clients, with the consent count and the excluded ones named", async ({ page }) => {
  const errors = collectErrors(page);
  await openClients(page);
  const summary = page.getByTestId("segment-summary");
  await expect(summary).toContainText("В сегменте 17 клиентов · в рассылку 11");
  await expect(summary.getByTestId("without-consent")).toHaveText("без согласия: 6");
  await expect(page.getByRole("link", { name: "WhatsApp-рассылка · 11" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("a20-clients.png"), fullPage: true });
  expect(errors).toEqual([]);
});

test("December birthdays: 6 in the segment, 5 go to the mailing", async ({ page }) => {
  await openClients(page);
  await showFilters(page);
  const builder = page.getByTestId("segment-builder");
  await builder.getByLabel("День рождения").selectOption("12");
  const summary = page.getByTestId("segment-summary");
  await expect(summary).toContainText("В сегменте 6 клиентов · в рассылку 5");
  await expect(summary.getByTestId("without-consent")).toHaveText("без согласия: 1");
  const mailing = page.getByRole("link", { name: "WhatsApp-рассылка · 5" });
  await expect(mailing).toHaveAttribute("href", /birthMonth=12.*consent=yes/);
  await page.screenshot({ path: test.info().outputPath("a20-segment-birthdays.png"), fullPage: true });

  await builder.getByLabel("Согласие").selectOption("no");
  await expect(summary).toContainText("В сегменте 1 клиент · в рассылку 0");
  await expect(builder.getByRole("button", { name: "WhatsApp-рассылка · 0" })).toBeDisabled();

  await builder.getByRole("button", { name: "Сбросить" }).click();
  await expect(summary).toContainText("В сегменте 17 клиентов");
});

test("tags combine and an empty segment offers a reset", async ({ page }) => {
  await openClients(page);
  await showFilters(page);
  const builder = page.getByTestId("segment-builder");
  await builder.getByRole("button", { name: "Отзыв 5★" }).click();
  await builder.getByRole("button", { name: "Рекомендует нас" }).click();
  await expect(page.getByTestId("segment-summary")).toContainText("В сегменте 1 клиент");
  await builder.getByRole("button", { name: "Была жалоба" }).click();
  await expect(page.getByTestId("segment-empty")).toBeVisible();
});

test.describe("desktop", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1024, "desktop layout only");

  test("table sorted by LTV, a row opens the client panel with LGPD actions", async ({ page }) => {
    await openClients(page);
    const table = page.getByTestId("clients-table");
    await expect(table.locator("tbody tr").first()).toContainText("Rafael");
    await table.getByRole("button", { name: "Fernanda" }).click();
    const aside = page.getByTestId("client-aside");
    await expect(aside).toContainText("Fernanda");
    await expect(aside).toContainText("да, с 05/12/2026");
    await expect(aside).toContainText("09/12");

    await aside.getByRole("button", { name: "Экспорт данных клиента" }).click();
    const exportDialog = page.getByRole("dialog", { name: "Выгрузить данные: Fernanda?" });
    const download = page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: "Скачать файл" }).click();
    expect((await download).suggestedFilename()).toBe("casa-prumo-client-fernanda-2026-12-07.json");

    await aside.getByRole("button", { name: "Удалить по запросу" }).click();
    const erase = page.getByRole("dialog", { name: "Удалить данные: Fernanda?" });
    const confirm = erase.getByRole("button", { name: "Удалить данные" });
    await expect(confirm).toBeDisabled();
    await erase.getByLabel("Fernanda сам(а) попросил(а) удалить данные").check();
    await confirm.click();
    await expect(page.getByText("Прототип: данные Fernanda не удалены.", { exact: false })).toBeVisible();
    await expect(table.getByRole("button", { name: "Fernanda" })).toBeVisible();
  });

  test("the manager sees clients but no LGPD actions", async ({ page }) => {
    await page.goto("/goals");
    await page.evaluate(() => window.localStorage.setItem("cp:demo-role", "manager"));
    await openClients(page);
    await page.getByTestId("clients-table").getByRole("button", { name: "Ana Ribeiro" }).click();
    await expect(page.getByTestId("client-aside")).toContainText("Ana Ribeiro");
    await expect(page.getByTestId("client-lgpd")).toHaveCount(0);
  });
});

test.describe("phone", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) >= 768, "phone layout only");

  test("cards open the full-screen client sheet", async ({ page }) => {
    await openClients(page);
    await expect(page.getByTestId("segment-builder").getByLabel("Город")).toBeHidden();
    await page.getByRole("listitem").filter({ hasText: "Rafael" }).getByRole("button").click();
    const sheet = page.getByRole("dialog", { name: "Клиент" });
    await expect(sheet).toContainText("Rafael");
    await expect(sheet.getByTestId("client-lgpd")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("a20-client-sheet.png") });
  });
});

test("Portuguese: the clients tab has no missing texts", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: "http://localhost:3100" }]);
  const errors = collectErrors(page);
  await page.goto("/orders?tab=clients");
  await expect(page.getByTestId("segment-summary")).toContainText("No segmento: 17 clientes · para envio 11");
  const text = await page.locator("body").innerText();
  expect(text).not.toContain("MISSING_MESSAGE");
  expect(text).not.toMatch(/\borders\.[a-zA-Z]+/);
  expect(errors).toEqual([]);
});
