import { expect, test, type Page } from "@playwright/test";
import { base32Decode, totpCode, totpStep } from "../../src/server/auth/totp";

/**
 * B-46, RUNBOOK_INSTALL.md step 24 on a freshly installed panel: the owner signs in with the
 * password of step 23, connects Google Authenticator (the test plays the phone with the key shown
 * on the screen), keeps the 10 backup codes, signs out, and signs in again with a fresh code.
 */

const email = process.env.INSTALL_EMAIL ?? "";
const password = process.env.INSTALL_PASSWORD ?? "";

async function signIn(page: Page) {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Вход в панель" })).toBeVisible();
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page).toHaveURL(/\/login\/2fa$/);
}

const codeField = (page: Page) => page.getByRole("textbox", { name: "Код из 6 цифр" });

test("the owner made by owner-create signs in and connects Google Authenticator", async ({ page }) => {
  test.setTimeout(120_000);
  expect(email && password, "INSTALL_EMAIL and INSTALL_PASSWORD").toBeTruthy();

  await signIn(page);
  await expect(page.getByText("Подключите Google Authenticator").first()).toBeVisible();
  await expect(page.getByRole("img", { name: "QR-код для Google Authenticator" })).toBeVisible();
  const secret = base32Decode(
    ((await page.getByTestId("totp-secret").textContent()) ?? "").replace(/\s/g, ""),
  );
  expect(secret).not.toBeNull();
  const enrolStep = totpStep(Date.now());
  await codeField(page).fill(totpCode(secret!, enrolStep));
  await page.getByRole("button", { name: "Подключить" }).click();
  const list = page.getByTestId("backup-codes");
  await expect(list).toBeVisible();
  expect(await list.getByRole("listitem").count()).toBe(10);
  await page.getByRole("button", { name: "Коды сохранены, продолжить" }).click();
  await expect(page).not.toHaveURL(/\/login(\/|$|\?)/, { timeout: 15_000 });
  await page.screenshot({ path: "test-results/screens/b46-owner-home-1440.png", fullPage: true });

  await page.getByTestId("sign-out").filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/login$/);

  // A code is used once: wait for the app's next code, as the owner would.
  await expect
    .poll(() => totpStep(Date.now()), { timeout: 40_000, intervals: [1_000] })
    .toBeGreaterThan(enrolStep);
  await signIn(page);
  await expect(page.getByTestId("totp-secret")).toHaveCount(0);
  await codeField(page).fill(totpCode(secret!, totpStep(Date.now())));
  await page.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page).not.toHaveURL(/\/login(\/|$|\?)/, { timeout: 15_000 });
});
