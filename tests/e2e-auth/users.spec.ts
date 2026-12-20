import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-12: Settings → «Пользователи и права» on the real users table. The owner
 * invites a person, copies the link shown once, the person sets a password
 * from it and sets up Google Authenticator at the first sign-in; the owner
 * signs their devices out (all, then one), takes a right away in the role
 * matrix and gives it back, makes them a manager (B-12c), resets their 2FA
 * (B-12b), then deactivates them and the password stops working. Runs once, in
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
  // Real data: the devices card lists staff sign-ins, not the demo's invented devices.
  await expect(page.getByTestId("users-devices")).toContainText("Где сейчас вошли сотрудники");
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
  await passSecondFactor(guest, email);
  await expect(guest).not.toHaveURL(/\/login/);

  // The link works once: the form opens, the server refuses the used link.
  const again = await guestContext.newPage();
  await again.goto(new URL(link).pathname + new URL(link).hash);
  await again.getByLabel("Пароль", { exact: true }).fill(INVITE_PASSWORD);
  await again.getByLabel("Повторите пароль").fill(INVITE_PASSWORD);
  await again.getByRole("button", { name: "Задать пароль" }).click();
  await expect(again.getByTestId("reset-link-invalid")).toBeVisible();

  // B-12b: the owner sees the person's device and signs them out everywhere.
  await page.reload();
  const active = list.getByRole("listitem").filter({ hasText: email });
  await expect(active.getByText("Активен")).toBeVisible();
  await expect(active.getByText("Включена")).toBeVisible();
  const devices = page.getByTestId("users-devices");
  await expect(devices.getByRole("listitem").filter({ hasText: "Ana Convidada" })).toHaveCount(1);
  await shoot(page, "devices");
  await active.getByRole("button", { name: "Выйти везде" }).click();
  await expect(page.getByText("Ana Convidada: выход на всех устройствах")).toBeVisible();
  await expect(devices.getByRole("listitem").filter({ hasText: "Ana Convidada" })).toHaveCount(0);
  await guest.reload();
  await expect(guest).toHaveURL(/\/login$/);

  // Signed in again; the owner ends that one device.
  await typeCredentials(guest, email, INVITE_PASSWORD);
  await passSecondFactor(guest, email);
  await expect(guest).not.toHaveURL(/\/login/);

  // B-12c: the owner takes Goals away from contractors; the dock and the gate follow at once.
  const dockGoals = guest.locator('header nav a[href="/goals"]');
  await guest.goto("/partner-panel");
  await expect(dockGoals).toHaveCount(1);
  await page.reload();
  const matrix = page.getByTestId("permission-matrix");
  const goalsView = matrix.getByTestId("matrix-goals-contractor-view");
  await expect(goalsView).toHaveAttribute("aria-pressed", "true");
  // Never more than PLANNER_DEV §4: the accountant has no Goals switch at all.
  await expect(matrix.getByTestId("matrix-goals-accountant-view")).toHaveCount(0);
  await goalsView.click();
  await expect(page.getByText("Права сохранены: Подрядчик · Цели и задачи")).toBeVisible();
  await expect(goalsView).toHaveAttribute("aria-pressed", "false");
  await expect(matrix.getByTestId("matrix-goals-contractor")).toContainText("изменено");
  await shoot(page, "matrix");
  await guest.goto("/goals");
  await expect(guest).toHaveURL(/\/partner-panel$/);
  await expect(dockGoals).toHaveCount(0);
  await matrix.getByRole("button", { name: "Вернуть по умолчанию" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Вернуть по умолчанию" }).click();
  await expect(page.getByText("Возвращена 1 ячейка")).toBeVisible();
  await expect(goalsView).toHaveAttribute("aria-pressed", "true");
  await guest.goto("/goals");
  await expect(guest).toHaveURL(/\/goals$/);

  // B-12c: the owner makes them a manager; Orders opens for them on their next click.
  await list
    .getByRole("listitem")
    .filter({ hasText: email })
    .getByRole("button", { name: "Изменить роль" })
    .click();
  const roleForm = page.getByTestId("role-form");
  await expect(roleForm).toContainText("Роль и должность: Ana Convidada");
  await roleForm.getByLabel("Роль").selectOption({ label: "Менеджер" });
  await expect(roleForm.getByText("Контент")).toHaveCount(0);
  await roleForm.getByLabel("Должность").fill("Atendimento");
  await shoot(page, "role");
  await roleForm.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Роль и должность сохранены: Ana Convidada")).toBeVisible();
  await expect(roleForm).toHaveCount(0);
  const changed = list.getByRole("listitem").filter({ hasText: email });
  await expect(changed.getByText("Менеджер")).toBeVisible();
  await expect(changed.getByText("Atendimento")).toBeVisible();
  await guest.goto("/orders");
  await expect(guest).toHaveURL(/\/orders$/);
  await expect(guest.locator('header nav a[href="/orders"]')).toHaveCount(1);
  // The owner's own row cannot change role.
  await expect(
    list.getByRole("listitem").filter({ hasText: OWNER }).getByRole("button", { name: "Изменить роль" }),
  ).toHaveCount(0);
  await page.reload();
  const device = devices.getByRole("listitem").filter({ hasText: "Ana Convidada" });
  await expect(device).toHaveCount(1);
  await device.getByRole("button", { name: "Выйти на устройстве" }).click();
  await expect(device).toHaveCount(0);
  await guest.reload();
  await expect(guest).toHaveURL(/\/login$/);

  // «Сбросить 2FA»: asked first; the next sign-in sets the phone up again.
  await active.getByRole("button", { name: "Сбросить 2FA" }).click();
  const resetDialog = page.getByRole("dialog");
  await expect(resetDialog).toContainText("Сбросить 2FA для Ana Convidada?");
  await shoot(page, "reset-2fa");
  await resetDialog.getByRole("button", { name: "Сбросить 2FA" }).click();
  await expect(active.getByText("Обязательна, не включена")).toBeVisible();
  await expect(active.getByRole("button", { name: "Сбросить 2FA" })).toHaveCount(0);
  await typeCredentials(guest, email, INVITE_PASSWORD);
  await expect(guest).toHaveURL(/\/login\/2fa$/);
  await expect(guest.getByRole("img", { name: "QR-код для Google Authenticator" })).toBeVisible();
  // The owner's own row has neither button: the owner's lost phone is the console step.
  const ownRow = list.getByRole("listitem").filter({ hasText: OWNER });
  await expect(ownRow.getByRole("button", { name: "Сбросить 2FA" })).toHaveCount(0);

  // The owner deactivates them.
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
