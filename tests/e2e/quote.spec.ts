import { expect, test, type Page } from "@playwright/test";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

const isPhone = (width = 0) => width < 768;

test("quote of Patrícia matches the mockup and recalculates with an upsell", async ({ page, viewport }) => {
  const errors = collectErrors(page);
  await page.goto("/orders/quote/0151");
  await expect(page.getByRole("heading", { name: "Patrícia · ТВ и рулонная штора" })).toBeVisible();
  await expect(page.getByTestId("price-step")).toHaveText("Ступень цены недели: База");
  const total = isPhone(viewport?.width) ? page.getByTestId("quote-sticky") : page.getByTestId("quote-total");
  await expect(total).toContainText("R$ 530");
  await expect(page.getByTestId("target-warning")).toContainText("Чек R$ 530 ниже цели R$ 750 на R$ 220");
  await expect(page.locator("textarea")).toHaveValue(/R\$ 530,00/);

  await page.getByRole("button", { name: /Полки и зеркала, до 5 точек · R\$ 250 → итого R\$ 780/ }).click();
  await expect(total).toContainText("R$ 780");
  await expect(page.getByTestId("target-met")).toBeVisible();
  await expect(page.locator("textarea")).toHaveValue(/R\$ 780,00/);
  expect(errors).toEqual([]);
});

test("owner sees the margin; manager does not", async ({ page, viewport }) => {
  await page.goto("/orders/quote/0151");
  if (isPhone(viewport?.width)) {
    await page.getByText("Маржа (только вы)").click();
  }
  await expect(page.getByTestId("margin-value").filter({ visible: true })).toHaveText("R$ 253 · 48%");

  await page.evaluate(() => window.localStorage.setItem("cp:demo-role", "manager"));
  await page.reload();
  await expect(page.getByTestId("client-card")).toBeVisible();
  await expect(page.getByTestId("margin-rows")).toHaveCount(0);
});

test("modifiers, quantity and the PDF preview follow the saved draft", async ({ page, viewport }) => {
  test.skip(isPhone(viewport?.width), "desktop flow; the phone checks the sticky total above");
  await page.goto("/orders/quote/0151");
  await page.getByRole("button", { name: "Срочно · +25%" }).click();
  await expect(page.getByTestId("quote-total")).toHaveText("R$ 663");
  await page.getByRole("button", { name: "Увеличить количество: Рулонная штора, гостиная" }).click();
  await expect(page.getByTestId("quote-total")).toHaveText("R$ 850");
  await page.getByRole("button", { name: "Сохранить черновик" }).click();
  await expect(page.getByText("Черновик сохранён на этом устройстве")).toBeVisible();

  await page.goto("/print/quote/0151");
  await expect(page.getByTestId("pdf-total")).toHaveText("R$ 850,00");
  await expect(page.getByTestId("quote-pdf")).toContainText("Persiana rolô, sala");
});

test("an empty draft cannot be sent", async ({ page }) => {
  await page.goto("/orders/quote/0150");
  await expect(page.getByText("Добавьте хотя бы одну позицию, чтобы отправить смету")).toBeVisible();
  for (const button of await page.getByRole("button", { name: /WhatsApp/ }).all()) {
    if (await button.isVisible()) await expect(button).toBeDisabled();
  }
});
