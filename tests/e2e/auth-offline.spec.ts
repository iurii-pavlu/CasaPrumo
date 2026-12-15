import { expect, test, type Page } from "./fixtures";

/** A-35: static sign-in screens (S-29), offline page (S-30) and the install prompt. */

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

/** Saved under test-results/screens for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/a35-${name}-${width}.png`, fullPage: true });
}

/** True once the service worker has stored the offline page. */
async function offlinePageCached(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    for (const name of await caches.keys()) {
      if (await (await caches.open(name)).match("/offline")) return true;
    }
    return false;
  });
}

test("login → 2FA code → Goals for the owner, with the new-device notice", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Вход в панель" })).toBeVisible();
  await expect(page.getByTestId("auth-note")).toContainText("Демо-режим");
  await shoot(page, "login");

  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByText("Введите e-mail и пароль.")).toBeVisible();

  await page.getByLabel("E-mail").fill("iurii@casaprumo.example");
  await page.getByLabel("Пароль").fill("demo-only");
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page).toHaveURL(/\/login\/2fa$/);
  await expect(page.getByTestId("new-device-notice")).toContainText("Новое устройство");

  const code = page.getByLabel("Код из 6 цифр");
  await code.fill("12a3");
  await expect(code).toHaveValue("123");
  await page.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page.getByText("Нужен код из 6 цифр.")).toBeVisible();
  await code.fill("123456");
  await shoot(page, "2fa");
  await page.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page).toHaveURL(/\/goals$/);
  expect(errors).toEqual([]);
});

test("the installer also enters the 2FA code and lands in the phone app", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Демо: войти как").selectOption("installer");
  await page.getByLabel("E-mail").fill("mestre@casaprumo.example");
  await page.getByLabel("Пароль").fill("demo-only");
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page).toHaveURL(/\/login\/2fa$/);
  await page.getByRole("textbox", { name: "Код из 6 цифр" }).fill("654321");
  await page.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page).toHaveURL(/\/m$/);
});

test("password reset answers the same way for any address", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Забыли пароль?" }).click();
  await expect(page).toHaveURL(/\/reset$/);
  // The login page stays in the DOM hidden after the soft navigation: use the visible field.
  await page.getByRole("textbox", { name: "E-mail" }).fill("someone@example.com");
  await page.getByRole("button", { name: "Отправить ссылку" }).click();
  await expect(page.getByTestId("reset-sent")).toContainText("Если этот адрес есть в системе");
  await shoot(page, "reset");
});

test("the sign-in screens speak Portuguese after the switch", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "PT", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Entrar no painel" })).toBeVisible();
});

test("with the network off any page shows the offline page, and comes back online", async ({
  page,
  context,
}) => {
  await page.goto("/goals");
  await expect(page.getByTestId("section-title")).toHaveText("Цели и задачи");
  await expect.poll(() => offlinePageCached(page), { timeout: 20_000 }).toBe(true);

  await context.setOffline(true);
  await page.goto("/orders");
  await expect(page.getByTestId("offline-title")).toHaveText("Нет сети");
  await expect(page.getByTestId("offline-last-online")).toContainText("Последнее подключение");
  await expect(page.getByText("R$ 8.430")).toHaveCount(0);
  await shoot(page, "offline");

  await context.setOffline(false);
  await expect(page.getByTestId("section-title")).toHaveText("Заказы и клиенты", { timeout: 15_000 });
});

/** Fires a fake browser install event; `prompt()` records that it was called. */
async function offerInstall(page: Page) {
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: string }>;
    };
    event.prompt = async () => {
      (window as unknown as { promptCalled: boolean }).promptCalled = true;
    };
    event.userChoice = Promise.resolve({ outcome: "accepted" });
    window.dispatchEvent(event);
  });
}

test("the install prompt uses the browser dialog and «Не сейчас» hides it", async ({ page }) => {
  await page.goto("/goals");
  await page.waitForLoadState("networkidle");
  const prompt = page.getByTestId("install-prompt");
  // The listener attaches on hydration; offer again until the card shows.
  await expect(async () => {
    await offerInstall(page);
    await expect(prompt).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await expect(prompt).toContainText("Установить Casa Prumo");
  await shoot(page, "install-prompt");
  await prompt.getByRole("button", { name: "Установить" }).click();
  await expect(prompt).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { promptCalled?: boolean }).promptCalled)).toBe(
    true,
  );

  await offerInstall(page);
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "Не сейчас" }).click();
  await expect(prompt).toHaveCount(0);
  expect(await page.evaluate(() => window.localStorage.getItem("cp:install-dismissed-at"))).not.toBeNull();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await offerInstall(page);
  await expect(prompt).toHaveCount(0);
});
