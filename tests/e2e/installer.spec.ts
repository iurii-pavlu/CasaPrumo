import { expect, test, type Page } from "@playwright/test";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

test.describe("installer app", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 500, "phone-first screen, checked at 390 px");

  test("runs a job from start to Pix payment and moves to the next one", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/m");
    await page.waitForLoadState("networkidle");
    const job = page.getByTestId("current-job");
    await expect(page.getByText("Сегодня · 3 заказа")).toBeVisible();
    await expect(job).toContainText("Beatriz");

    await job.getByRole("button", { name: "Начать работу" }).click();
    const finish = job.getByRole("button", { name: "Завершить работу" });
    await expect(finish).toBeDisabled();

    await job.getByRole("button", { name: "Добавить фото (демо)" }).click();
    await job.getByRole("button", { name: "Добавить фото (демо)" }).click();
    await expect(job.getByTestId("photos-after")).toContainText("2 из 2");
    await expect(job.getByTestId("finish-needs")).toContainText("1 пункт");
    await expect(finish).toBeDisabled();

    await job.getByLabel("Фото до и после").check();
    await expect(finish).toBeEnabled();
    await finish.click();

    await expect(job.getByText("Ожидаем оплату…")).toBeVisible();
    await job.getByRole("button", { name: "Симулировать оплату (прототип)" }).click();
    await expect(job.getByText(/Оплачено по Pix/)).toBeVisible();

    await job.getByRole("button", { name: "Следующий заказ" }).click();
    await expect(page.getByTestId("current-job")).toContainText("Cláudia");
    expect(errors).toEqual([]);
  });

  test("shows the Pix error state and lets the installer retry", async ({ page }) => {
    await page.goto("/m?pix=error");
    await page.waitForLoadState("networkidle");
    const job = page.getByTestId("current-job");
    await job.getByRole("button", { name: "Начать работу" }).click();
    await job.getByLabel("Фото до и после").check();
    await job.getByRole("button", { name: "Добавить фото (демо)" }).click();
    await job.getByRole("button", { name: "Добавить фото (демо)" }).click();
    await job.getByRole("button", { name: "Завершить работу" }).click();

    await expect(job.getByTestId("pix-error")).toBeVisible();
    await job.getByRole("button", { name: "Повторить Pix" }).click();
    await expect(job.getByText("Ожидаем оплату…")).toBeVisible();
  });

  test("switches the installer app to Portuguese and keeps it", async ({ page }) => {
    await page.goto("/m");
    await page.waitForLoadState("networkidle");
    await page.getByTestId("installer-locale-toggle").click();
    await expect(page.getByRole("button", { name: "Iniciar serviço" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: /Hoje/ })).toBeVisible();
    await page.getByTestId("installer-locale-toggle").click();
    await expect(page.getByText("Сегодня · 3 заказа")).toBeVisible();
  });

  test("opens the placeholder tabs", async ({ page }) => {
    await page.goto("/m");
    await page.getByRole("link", { name: "Профиль" }).click();
    await expect(page).toHaveURL(/\/m\/perfil$/);
    await page.getByRole("link", { name: "Перейти в панель владельца (прототип)" }).click();
    await expect(page).toHaveURL(/\/goals$/);
  });
});

test("renders the installer app as a phone column on a desktop", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/m");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("current-job")).toContainText("Beatriz");
  await expect(page.getByRole("navigation")).toBeVisible();
  expect(errors).toEqual([]);
});
