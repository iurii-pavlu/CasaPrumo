import { expect, test, type Page } from "@playwright/test";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function openOrders(page: Page) {
  await page.goto("/orders");
  await expect(page.getByTestId("orders-screen")).toBeVisible();
}

test("shows the KPI strip from the seed", async ({ page }) => {
  const errors = collectErrors(page);
  await openOrders(page);
  const screen = page.getByTestId("orders-screen");
  await expect(screen.getByText("Лиды за неделю")).toBeVisible();
  await expect(screen.getByText("36%")).toBeVisible();
  await expect(screen.getByText("R$ 812", { exact: true })).toBeVisible();
  await expect(screen.getByText("из 25 заказов")).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe("desktop pipeline", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1024, "desktop layout only");

  test("six columns with Ana Ribeiro open on the side", async ({ page }) => {
    await openOrders(page);
    for (const id of ["new_lead", "quote_sent", "visit_scheduled", "job_scheduled", "paid", "lost"]) {
      await expect(page.getByTestId(`column-${id}`)).toBeVisible();
    }
    await expect(page.getByTestId("column-paid").getByText("ещё 6 заказов")).toBeVisible();
    const aside = page.getByTestId("client-aside");
    await expect(aside).toContainText("Ana Ribeiro");
    await expect(aside.getByTestId("order-margin")).toContainText("R$ 517 · 44%");
    await page.getByTestId("order-card-0144").getByRole("button").first().click();
    await expect(aside).toContainText("Helena");
  });

  test("dragging to Потерян asks for the refusal reason", async ({ page }) => {
    await openOrders(page);
    await page.dragAndDrop("[data-testid=order-card-0143]", "[data-testid=column-lost]");
    const dialog = page.getByRole("dialog", { name: "Почему потерян заказ #0143?" });
    await dialog.getByLabel("Дорого").check();
    await dialog.getByRole("button", { name: "Отметить потерянным" }).click();
    await expect(page.getByTestId("column-lost").getByTestId("order-card-0143")).toContainText("Дорого");
  });

  test("moving to paid needs the owner's override", async ({ page }) => {
    await openOrders(page);
    await page.getByLabel("Переместить в…").selectOption({ label: "Сдано и оплачено" });
    const dialog = page.getByRole("dialog", { name: "Оплата по заказу #0142 не найдена" });
    await dialog.getByRole("button", { name: "Отметить оплаченным" }).click();
    await expect(page.getByTestId("column-paid").getByTestId("order-card-0142")).toBeVisible();
  });

  test("plain view shows the pipeline as a table", async ({ page }) => {
    await openOrders(page);
    await page.keyboard.press("v");
    await expect(page.getByTestId("orders-table")).toContainText("Ana Ribeiro");
    await expect(page.getByTestId("pipeline")).toHaveCount(0);
  });
});

test.describe("phone pipeline", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) >= 768, "phone layout only");

  test("column selector and full-screen client sheet with Pix", async ({ page }) => {
    await openOrders(page);
    await page.getByRole("button", { name: "Смета отправлена 2" }).click();
    await page.getByRole("button", { name: "Ana Ribeiro, заказ #0142" }).click();
    const sheet = page.getByRole("dialog", { name: "Клиент" });
    await expect(sheet).toContainText("Ed. Atlântico Sul, apto 1802");
    await sheet.getByRole("button", { name: "Pix-счёт" }).click();
    await expect(page.getByRole("dialog", { name: "Pix-счёт · заказ #0142" })).toContainText("R$ 1.180,00");
  });
});

test("the manager does not see the margin", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 1024, "margin sits in the desktop side panel");
  await page.goto("/goals");
  await page.evaluate(() => window.localStorage.setItem("cp:demo-role", "manager"));
  await openOrders(page);
  await expect(page.getByTestId("client-aside")).toContainText("Ana Ribeiro");
  await expect(page.getByTestId("order-margin")).toHaveCount(0);
});

test("?state=empty shows the empty pipeline", async ({ page }) => {
  await page.goto("/orders?state=empty");
  await expect(page.getByText("Пока нет заявок.")).toBeVisible();
});

test("the city tab filters the pipeline and is kept across sections", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 1024, "desktop pipeline shows every column");
  await openOrders(page);
  await page.getByRole("button", { name: "Блуменау", exact: true }).click();
  await expect(page.getByTestId("order-card-0150")).toBeVisible();
  await expect(page.getByTestId("order-card-0142")).toHaveCount(0);
  await expect(page.getByTestId("client-aside")).toHaveCount(0);
  await page.goto("/goals");
  await expect(page.getByRole("button", { name: "Блуменау", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await openOrders(page);
  await expect(page.getByTestId("order-card-0142")).toHaveCount(0);
  await page.getByRole("button", { name: "Все города" }).click();
  await expect(page.getByTestId("order-card-0142")).toBeVisible();
});
