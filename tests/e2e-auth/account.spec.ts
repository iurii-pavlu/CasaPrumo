import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor, phoneCode } from "./two-factor";

/**
 * B-09b: «Безопасность входа» for every role: the person's own signed-in
 * browsers, signing the others out, the «Новое устройство» notice and a new
 * password (current password + authenticator code) that signs every other
 * browser out. The password is set back at
 * the end, so the specs after this one sign in as before.
 */

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b09b-${name}-${width}.png`, fullPage: true });
}

async function typeCredentials(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page).toHaveURL(/\/login\/2fa$/);
}

test.beforeAll(({}, info) => {
  const { email } = info.project.metadata as { email: string };
  execFileSync(process.execPath, ["--import", "./scripts/ts-paths.mts", "scripts/set-password.mts", email], {
    input: `${E2E_PASSWORD}\n`,
    stdio: ["pipe", "inherit", "inherit"],
  });
});

test("own devices: a second browser is a new device, signed out from the first; the password changes and back", async ({
  page,
  context,
  browser,
}, info) => {
  const { email, home } = info.project.metadata as { email: string; home: string };
  const mobile = info.project.name === "mobile-390";
  // Own client addresses, so these sign-ins never share another spec's rate-limit window.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": mobile ? "203.0.113.61" : "203.0.113.63" });
  const securityPath = home === "/m" ? "/m/seguranca" : "/account";

  // First browser.
  await typeCredentials(page, email, E2E_PASSWORD);
  await passSecondFactor(page, email);
  await expect(page).toHaveURL(new RegExp(`${home}$`));

  // Second browser: no device cookie, so the code screen warns before the code.
  const other = await browser.newContext({
    ...info.project.use,
    extraHTTPHeaders: { "x-forwarded-for": mobile ? "203.0.113.62" : "203.0.113.64" },
  });
  const second = await other.newPage();
  await typeCredentials(second, email, E2E_PASSWORD);
  await expect(second.getByTestId("new-device-notice")).toBeVisible();
  await shoot(second, "new-device");
  await passSecondFactor(second, email);
  await expect(second).toHaveURL(new RegExp(`${home}$`));

  // The way in from the person's own menu.
  if (home === "/m") {
    await page.goto("/m/perfil");
    await page.getByTestId("security-link").click();
  } else {
    await page.getByTestId("account-link").click();
  }
  await expect(page).toHaveURL(new RegExp(`${securityPath}$`));
  await expect(page.getByRole("heading", { name: "Безопасность входа" })).toBeVisible();
  await expect(page.getByTestId("device-current")).toHaveCount(1);
  await expect(page.getByTestId("device-other")).not.toHaveCount(0);
  await shoot(page, "account");

  await page.getByTestId("sign-out-others").click();
  await page.getByRole("dialog").getByRole("button", { name: "Выйти на всех других устройствах" }).click();
  await expect(page.getByText(/Выход на других устройствах: \d+/)).toBeVisible();
  await expect(page.getByTestId("device-other")).toHaveCount(0);
  await second.goto(home);
  await expect(second).toHaveURL(/\/login$/);
  await other.close();

  // Password: a wrong current one and a wrong code are refused, then changed, then set back.
  const newPassword = `e2e-b09b-${Date.now()}`;
  const change = async (current: string, next: string, code?: string) => {
    await page.getByLabel("Текущий пароль").fill(current);
    await page.getByLabel("Новый пароль", { exact: true }).fill(next);
    await page.getByLabel("Повторите новый пароль").fill(next);
    await page.getByTestId("password-code").fill(code ?? (await phoneCode(email)));
    await page.getByRole("button", { name: "Сменить пароль" }).click();
  };
  await change("not-the-password", newPassword);
  await expect(page.getByText("Текущий пароль неверный.")).toBeVisible();
  await shoot(page, "password-wrong");
  await change(E2E_PASSWORD, newPassword, "000000");
  await expect(page.getByText("Код неверный или уже использован.", { exact: false })).toBeVisible();
  await change(E2E_PASSWORD, newPassword);
  await expect(page.getByText(/Пароль изменён\. Другие устройства вышли: \d+\./)).toBeVisible();
  // This browser stays signed in.
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`${securityPath}$`));
  await change(newPassword, E2E_PASSWORD);
  await expect(page.getByText(/Пароль изменён\./).first()).toBeVisible();
});
