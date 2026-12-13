import { expect, test, type Page } from "@playwright/test";

/** A-31: Mailing (S-20) — templates, wa.me queue with bulk mode, send log, consent rule. */

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByTestId("mailing")).toBeVisible();
}

/** Saved under test-results/screenshots for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screenshots/mailing-${name}-${width}.png`, fullPage: true });
}

test("templates with the wa.me-only banner and a PT-BR preview", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/mailing");
  await expect(page.getByTestId("mailing-banner")).toHaveText(
    "Только ссылки wa.me. Массовой автоматической отправки нет.",
  );
  const aniv = page.getByTestId("template-ANIV");
  await expect(aniv).toContainText("{nome} — имя клиента");
  await expect(aniv.getByTestId("template-preview")).toContainText(
    "Olá, Ana! A Casa Prumo deseja um feliz aniversário. Como presente: 10% de desconto na próxima instalação.",
  );
  await shoot(page, "templates");

  await page.getByTestId("template-INDICA").getByRole("button", { name: "Взять в очередь" }).click();
  await expect(page.getByTestId("mailing-queue")).toBeVisible();
  await expect(page.getByRole("combobox", { name: /^Шаблон/ })).toHaveValue("INDICA");
  expect(errors).toEqual([]);
});

test("segment from Clients: only consented clients are queued, bulk mode one by one", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/mailing?birthMonth=12&consent=yes");
  const segment = page.getByTestId("queue-segment");
  await expect(segment).toContainText("Сегмент из «Клиентов»");
  await expect(segment).toContainText("День рождения: декабрь");
  await expect(page.getByTestId("queue-summary")).toContainText("В сегменте 6 клиентов · в очередь 5");
  await expect(page.getByTestId("queue-excluded")).toHaveText("без согласия: 1 — не попадут в очередь");

  await page.getByRole("button", { name: "Подготовить чаты · 5" }).click();
  const list = page.getByRole("list", { name: "Подготовленные чаты" });
  await expect(list.getByRole("listitem")).toHaveCount(5);
  await expect(page.getByTestId("queue-item-c-patricia")).toHaveCount(0);
  const counters = page.getByTestId("queue-counters");
  await expect(counters).toContainText("Подготовлено5");
  await expect(counters).toContainText("Открыто0");

  const first = list.getByRole("listitem").first();
  const name = (await first.locator("span").first().textContent())?.trim() ?? "";
  await expect(first).toContainText(`Olá, ${name}!`);
  await page.getByRole("button", { name: `Открыть следующий чат · ${name}` }).click();
  await expect(page.getByText(/Демо: ссылка wa\.me\/[\d·]+ не открывается/)).toBeVisible();
  await expect(first).toHaveAttribute("data-status", "opened");
  await first.getByRole("button", { name: "Отправил" }).click();
  await expect(first).toHaveAttribute("data-status", "sent_marked");
  await expect(counters).toContainText("Открыто1");
  await expect(counters).toContainText("Отмечено отправленным1");
  await shoot(page, "queue");

  await page.getByRole("tab", { name: "Журнал отправок" }).click();
  const rows = page.getByTestId("log-row");
  await expect(rows).toHaveCount(9);
  await expect(rows.first()).toContainText(name);
  await expect(rows.first()).toContainText("отмечено отправленным");
  await expect(rows.nth(1)).toContainText("чат открыт");
  expect(errors).toEqual([]);
});

test("a segment without consented clients cannot be queued", async ({ page }) => {
  await open(page, "/mailing?tags=partner&consent=yes");
  await expect(page.getByTestId("queue-summary")).toContainText("В сегменте 1 клиент · в очередь 0");
  await expect(page.getByTestId("queue-excluded")).toHaveText("без согласия: 1 — не попадут в очередь");
  await expect(page.getByRole("button", { name: "Подготовить чаты · 0" })).toBeDisabled();
  await expect(page.getByTestId("queue-nobody")).toBeVisible();
});

test("send log shows the earlier campaign, newest first", async ({ page }) => {
  await open(page, "/mailing?tab=log");
  const rows = page.getByTestId("log-row");
  await expect(rows).toHaveCount(7);
  await expect(rows.first()).toContainText("Camila");
  await expect(rows.first()).toContainText("04/12/2026 10:11");
  await expect(rows.first()).toContainText("чат открыт");
  await shoot(page, "log");
});
