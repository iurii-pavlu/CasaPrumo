import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";

/** B-08: the real sign-in, sign-out and password reset against PostgreSQL. */

const OUTBOX = "test-results/mail-outbox";

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b08-${name}-${width}.png`, fullPage: true });
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти" }).click();
}

/** How many `logout` entries this person got in the last minutes, and how many sessions they still have. */
async function afterSignOut(email: string) {
  const client = new Client({ connectionString: process.env.APP_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ logouts: string; sessions: string }>(
      `select (select count(*) from audit_events a where a.action = 'logout' and a.entity_id = u.id::text
                 and a.occurred_at > now() - interval '5 minutes') as logouts,
              (select count(*) from auth_sessions s where s.user_id = u.id) as sessions
         from users u where u.email = $1`,
      [email],
    );
    return { logouts: Number(rows[0].logouts), sessions: Number(rows[0].sessions) };
  } finally {
    await client.end();
  }
}

/** The reset link of the newest mock e-mail to this address. */
function resetLink(email: string): string {
  const files = readdirSync(OUTBOX).sort().reverse();
  for (const file of files) {
    const mail = JSON.parse(readFileSync(join(OUTBOX, file), "utf8")) as { to: string; text: string };
    if (mail.to === email) {
      const link = mail.text.match(/https?:\/\/\S+\/reset\/new#token=[A-Za-z0-9_-]{43}/)?.[0];
      if (link) return link;
    }
  }
  throw new Error(`no reset e-mail to ${email}`);
}

test("real sign-in: wrong password refused, right one signs in, sign-out ends the session", async ({
  page,
  context,
}, info) => {
  const { email, home } = info.project.metadata as { email: string; home: string };

  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Вход в панель" })).toBeVisible();
  await expect(page.getByLabel("Демо: войти как")).toHaveCount(0);
  await expect(page.getByTestId("auth-note")).toHaveCount(0);
  await shoot(page, "login");

  await signIn(page, email, "not-the-password");
  await expect(page.getByText("Неверный e-mail или пароль.")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await shoot(page, "login-refused");

  await signIn(page, email, E2E_PASSWORD);
  await expect(page).toHaveURL(/\/login\/2fa$/);
  await expect(page.getByTestId("auth-note")).toContainText("Пароль уже проверен");
  const session = (await context.cookies()).find((c) => c.name === "cp.session_token");
  expect(session?.httpOnly).toBe(true);
  expect(session?.sameSite).toBe("Lax");
  // 30 days, the longest a session can last (docs/adr/0008-auth.md).
  expect(session!.expires * 1000 - Date.now()).toBeGreaterThan(29 * 24 * 3600 * 1000);

  await page.getByRole("textbox", { name: "Код из 6 цифр" }).fill("123456");
  await page.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page).toHaveURL(new RegExp(`${home}$`));

  if (home === "/m") await page.goto("/m/perfil");
  await page.getByTestId("sign-out").filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/login$/);
  await expect
    .poll(async () => (await context.cookies()).some((c) => c.name === "cp.session_token"))
    .toBe(false);
  // The server ended the session itself and journalled it; the browser did not only forget the cookie.
  const after = await afterSignOut(email);
  expect(after.sessions).toBe(0);
  expect(after.logouts).toBeGreaterThan(0);
});

test("password reset by the e-mailed link signs in with the new password only", async ({ page }, info) => {
  const { email } = info.project.metadata as { email: string };
  const newPassword = `e2e-new-${Date.now()}`;

  await page.goto("/reset");
  await page.getByRole("textbox", { name: "E-mail" }).fill(email);
  await page.getByRole("button", { name: "Отправить ссылку" }).click();
  await expect(page.getByTestId("reset-sent")).toContainText("Если этот адрес есть в системе");

  await page.goto(resetLink(email));
  // The token leaves the address bar as soon as the page has read it.
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  await page.getByLabel("Новый пароль").fill(newPassword);
  await page.getByLabel("Повторите пароль").fill("something-else-1");
  await page.getByRole("button", { name: "Сохранить пароль" }).click();
  await expect(page.getByText("Пароли не совпадают.")).toBeVisible();
  await shoot(page, "new-password");

  await page.getByLabel("Новый пароль").fill(newPassword);
  await page.getByLabel("Повторите пароль").fill(newPassword);
  await page.getByRole("button", { name: "Сохранить пароль" }).click();
  await expect(page.getByTestId("password-changed")).toContainText("Пароль изменён");
  await shoot(page, "password-changed");

  // The link works once. Leave the page first: going to the same path with only a new
  // hash is a same-document navigation, so the form would not load the link again.
  await page.goto("/login");
  await page.goto(resetLink(email));
  await page.getByLabel("Новый пароль").fill(newPassword);
  await page.getByLabel("Повторите пароль").fill(newPassword);
  await page.getByRole("button", { name: "Сохранить пароль" }).click();
  await expect(page.getByTestId("reset-link-invalid")).toBeVisible();

  await signIn(page, email, newPassword);
  await expect(page).toHaveURL(/\/login\/2fa$/);
});
