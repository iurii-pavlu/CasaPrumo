import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-12c on the real database: the owner leaves Orders view only for the
 * manager (`role_permissions.can_edit` off). The manager still opens the
 * orders and a quote, but the screens offer no change: no «Новая заявка», the
 * quote's items, message and buttons are read-only, and a line says the
 * module is view only. The server refuses the writes anyway (B-10). The
 * matrix row is put back afterwards.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const MANAGER = "gerente.e2e@casaprumo.example";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

function ownerDb(): Client {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  return new Client({ connectionString: process.env.DATABASE_URL });
}

async function withOwnerDb<T>(run: (db: Client) => Promise<T>): Promise<T> {
  const db = ownerDb();
  await db.connect();
  try {
    return await run(db);
  } finally {
    await db.end();
  }
}

const ordersEdit = (canEdit: boolean) =>
  withOwnerDb((db) =>
    db.query(`update role_permissions set can_edit = $1 where role = 'manager' and module = 'orders'`, [
      canEdit,
    ]),
  );

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, email);
}

test.beforeAll(async ({}, info) => {
  if (info.project.name !== "desktop-1440") return;
  // A manager to sign in as (the seed has none with an e-mail), a known password, no authenticator yet.
  await withOwnerDb((db) =>
    db.query(
      `insert into users (name, email, role, status) values ('Gerente E2E', $1, 'manager', 'active')
       on conflict (lower(email)) do update set role = 'manager', status = 'active'`,
      [MANAGER],
    ),
  );
  execFileSync(
    process.execPath,
    ["--import", "./scripts/ts-paths.mts", "scripts/set-password.mts", MANAGER],
    {
      input: `${E2E_PASSWORD}\n`,
      stdio: ["pipe", "inherit", "inherit"],
    },
  );
  execFileSync(process.execPath, ["--import", "./scripts/ts-paths.mts", "scripts/reset-2fa.mts", MANAGER], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  await ordersEdit(false);
});

test.afterAll(async ({}, info) => {
  if (info.project.name !== "desktop-1440") return;
  await ordersEdit(true);
});

test("manager with Orders view only: the quote and the orders list offer no change", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "one manager sign-in per run");
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.23" });
  await signIn(page, MANAGER);

  await page.goto("/orders/quote/0151");
  await expect(page.getByTestId("quote-screen")).toBeVisible();
  await expect(page.getByTestId("read-only-note")).toBeVisible();
  // The quote is shown, nothing on it can be changed or sent.
  await expect(page.getByTestId("quote-total")).toBeVisible();
  // The editor is a disabled fieldset: every input and button in it is disabled.
  await expect(page.getByTestId("quote-editor")).toHaveAttribute("disabled", "");
  for (const button of await page.getByTestId("quote-editor").getByRole("button").all())
    await expect(button).toBeDisabled();
  await expect(page.getByRole("textbox", { name: /Сообщение/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Сохранить черновик" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Отправить в WhatsApp" })).toHaveCount(0);
  await expect(page.getByTestId("quote-pdf")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/b12c-quote-view-only-1440.png", fullPage: true });

  await page.goto("/orders");
  await expect(page.getByTestId("read-only-note")).toBeVisible();
  await expect(page.getByRole("button", { name: /Новая заявка/ })).toHaveCount(0);
  // The client's phone is shown, not offered to change (C-29).
  await expect(page.getByTestId("client-phone")).toBeVisible();
  await expect(page.getByTestId("change-phone")).toHaveCount(0);
});
