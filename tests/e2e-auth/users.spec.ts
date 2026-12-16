import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-12: Settings → «Пользователи и права» on the real users table. The owner
 * invites a person, copies the link shown once, the person sets a password
 * from it and is asked to set up Google Authenticator at the first sign-in;
 * the owner then deactivates them and the password stops working. Both widths
 * sign in as the owner (the 390 px run is the owner's phone).
 */

const OWNER = "iurii@casaprumo.example";
const INVITE_PASSWORD = "senha-do-convidado-e2e";

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b12-${name}-${width}.png`, fullPage: true });
}

async function typeCredentials(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти" }).click();
}

test("the owner invites a person, the link sets their password, deactivation closes the door", async ({
  page,
  browser,
}, info) => {
  const mobile = info.project.name === "mobile-390";
  // Own client addresses, so these sign-ins never share another spec's rate-limit window.
  const ownerIp = mobile ? "203.0.113.71" : "203.0.113.73";
  const guestIp = mobile ? "203.0.113.72" : "203.0.113.74";
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ownerIp });
  const email = `convite-${mobile ? "m" : "d"}-${Date.now()}@casaprumo.example`;

  await typeCredentials(page, OWNER, E2E_PASSWORD);
  await passSecondFactor(page, OWNER);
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
    extraHTTPHeaders: { "x-forwarded-for": guestIp },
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

  // The link works once.
  const again = await guestContext.newPage();
  await again.goto(new URL(link).pathname + new URL(link).hash);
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
