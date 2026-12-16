import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-12: Settings → «Пользователи и права» on the real users table. The owner
 * invites a person, copies the link shown once, the person sets a password
 * from it and is asked to set up Google Authenticator at the first sign-in;
 * the owner then deactivates them and the password stops working. Runs once, in
 * the 1440 px project (the owner's person there), with each screen also taken at
 * 390 px, so the 390 px project's other specs never meet an owner signed in by it.
 */

const OWNER = "iurii@casaprumo.example";
const INVITE_PASSWORD = "senha-do-convidado-e2e";

/** The screen at the phone's width and the computer's. */
async function shoot(page: Page, name: string) {
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.screenshot({ path: `test-results/screens/b12-${name}-${width}.png`, fullPage: true });
  }
  await page.setViewportSize(size);
}

async function typeCredentials(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти" }).click();
}

test.beforeAll(() => {
  // sign-in.spec.ts gives the owner a new password by the reset link; back to the known one.
  execFileSync(process.execPath, ["--import", "./scripts/ts-paths.mts", "scripts/set-password.mts", OWNER], {
    input: `${E2E_PASSWORD}\n`,
    stdio: ["pipe", "inherit", "inherit"],
  });
});

test("the owner invites a person, the link sets their password, deactivation closes the door", async ({
  page,
  browser,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "the owner's run; the 390 px screens are taken in it");
  // Own client addresses, so these sign-ins never share another spec's rate-limit window.
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.73" });
  const email = `convite-${Date.now()}@casaprumo.example`;

  await typeCredentials(page, OWNER, E2E_PASSWORD);
  await passSecondFactor(page, OWNER);
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto("/settings/users");
  const list = page.getByTestId("users-list");
  await expect(list).toBeVisible();
  await expect(list.getByText(OWNER)).toBeVisible();
  await expect(list.getByText("Это вы")).toBeVisible();
  // Real data: the demo's invented devices are not shown.
  await expect(page.getByTestId("users-devices")).toHaveCount(0);
  await shoot(page, "users");

  // Invite.
  await page.getByRole("button", { name: "+ Пригласить" }).click();
  const form = page.getByTestId("invite-form");
  await form.getByRole("button", { name: "Пригласить" }).click();
  await expect(form.getByText("Впишите имя")).toBeVisible();
  await form.getByLabel("Имя").fill("Ana Convidada");
  await form.getByLabel("E-mail").fill(email.toUpperCase());
  await form.getByLabel("Роль").selectOption({ label: "Подрядчик" });
  await form.getByLabel("Должность").fill("Vídeos");
  await form.getByRole("button", { name: "Пригласить" }).click();
  await expect(form.getByText("Отметьте рекламу, контент или оба")).toBeVisible();
  await form.getByLabel("Контент").check();
  await form.getByRole("button", { name: "Пригласить" }).click();

  const panel = page.getByTestId("invite-link");
  await expect(panel).toBeVisible();
  const link = await panel.getByTestId("invite-link-value").inputValue();
  expect(link).toMatch(/\/invite#token=[A-Za-z0-9_-]{43}$/);
  const row = list.getByRole("listitem").filter({ hasText: email });
  await expect(row.getByText("Приглашён")).toBeVisible();
  await expect(row.getByText("Контент")).toBeVisible();
  await shoot(page, "invite-link");
  await panel.getByRole("button", { name: "Готово" }).click();
  await expect(panel).toHaveCount(0);

  // The person opens the link in their own browser.
  const guestContext = await browser.newContext({
    ...info.project.use,
    extraHTTPHeaders: { "x-forwarded-for": "203.0.113.74" },
  });
  const guest = await guestContext.newPage();
  await guest.goto(new URL(link).pathname + new URL(link).hash);
  await expect(guest.getByRole("heading", { name: "Приглашение в панель" })).toBeVisible();
  // The token leaves the address bar.
  await expect(guest).toHaveURL(/\/invite$/);
  await shoot(guest, "invite-page");
  await guest.getByLabel("Пароль", { exact: true }).fill(INVITE_PASSWORD);
  await guest.getByLabel("Повторите пароль").fill(INVITE_PASSWORD);
  await guest.getByRole("button", { name: "Задать пароль" }).click();
  await expect(guest.getByText("Пароль задан")).toBeVisible();

  // First sign-in: the authenticator is set up now (B-09).
  await typeCredentials(guest, email, INVITE_PASSWORD);
  await expect(guest).toHaveURL(/\/login\/2fa$/);
  await expect(guest.getByRole("img", { name: "QR-код для Google Authenticator" })).toBeVisible();

  // The link works once: the form opens, the server refuses the used link.
  const again = await guestContext.newPage();
  await again.goto(new URL(link).pathname + new URL(link).hash);
  await again.getByLabel("Пароль", { exact: true }).fill(INVITE_PASSWORD);
  await again.getByLabel("Повторите пароль").fill(INVITE_PASSWORD);
  await again.getByRole("button", { name: "Задать пароль" }).click();
  await expect(again.getByTestId("reset-link-invalid")).toBeVisible();

  // The owner sees the person active and deactivates them.
  await page.reload();
  const active = list.getByRole("listitem").filter({ hasText: email });
  await expect(active.getByText("Активен")).toBeVisible();
  await active.getByRole("button", { name: "Отключить" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Отключить" }).click();
  await expect(active.getByText("Отключён")).toBeVisible();
  await expect(active.getByRole("button", { name: "Включить снова" })).toBeVisible();
  await shoot(page, "deactivated");

  await typeCredentials(guest, email, INVITE_PASSWORD);
  await expect(guest).toHaveURL(/\/login$/);
  await expect(guest.getByRole("alert")).toBeVisible();
  await guestContext.close();
});
