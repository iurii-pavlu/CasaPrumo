import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-10: the server gates every page and API by the signed-in person's role
 * (`role_permissions`). Runs before sign-in.spec.ts changes the password; sets it again anyway.
 */

const EXPORT = "/api/exports/client-data?client=no-such-client";
/** The journal's CSV (B-39b) is the owner's alone; a malformed day is refused before anything is read. */
const JOURNAL_EXPORT = "/api/exports/journal?day=not-a-day";

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b10-${name}-${width}.png`, fullPage: true });
}

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, email);
}

// Its own client address per width, so these sign-ins never share sign-in.spec.ts's rate-limit window.
test.beforeEach(async ({ context }, info) => {
  const ip = info.project.name === "mobile-390" ? "203.0.113.11" : "203.0.113.21";
  await context.setExtraHTTPHeaders({ "x-forwarded-for": ip });
});

test.beforeAll(({}, info) => {
  const { email } = info.project.metadata as { email: string };
  execFileSync(process.execPath, ["--import", "./scripts/ts-paths.mts", "scripts/set-password.mts", email], {
    input: `${E2E_PASSWORD}\n`,
    stdio: ["pipe", "inherit", "inherit"],
  });
});

test("signed out: every screen sends to the login, the export answers 401", async ({ page, request }) => {
  for (const path of [
    "/home",
    "/goals",
    "/orders",
    "/finance",
    "/settings/company",
    "/m",
    "/print/quote/0150",
  ]) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/login$/);
  }
  await expect(page.getByRole("heading", { name: "Вход в панель" })).toBeVisible();
  expect((await request.get(EXPORT)).status()).toBe(401);
  expect((await request.get(JOURNAL_EXPORT)).status()).toBe(401);
});

test("signed in: the role decides what opens, the demo role picker is gone", async ({ page }, info) => {
  const { email, home } = info.project.metadata as { email: string; home: string };
  await signIn(page, email);
  await expect(page).toHaveURL(new RegExp(`${home}$`));

  // The browser's cookie goes with page.request, so the API sees the same person.
  const exportStatus = async () => (await page.request.get(EXPORT)).status();

  if (home === "/m") {
    // Installer: the phone app only; the owner's screens send back to it, the export is refused.
    for (const path of ["/home", "/orders", "/finance", "/settings/company", "/goals"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/m$/);
    }
    expect(await exportStatus()).toBe(403);
    expect((await page.request.get(JOURNAL_EXPORT)).status()).toBe(403);
    await page.goto("/m/perfil");
    await expect(page.getByTestId("sign-out").first()).toBeVisible();
    await expect(page.getByText("В панель владельца (демо)")).toHaveCount(0);
    await shoot(page, "installer-profile");
  } else {
    // Owner: everything, Settings included; the export is allowed (404: no such client).
    for (const path of ["/orders", "/finance", "/settings/company", "/m"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(new RegExp(`${path}$`));
    }
    expect(await exportStatus()).toBe(404);
    expect((await page.request.get(JOURNAL_EXPORT)).status()).toBe(400);
    await page.goto("/goals");
    await expect(page.getByTestId("demo-menu-button")).toHaveCount(0);
    await shoot(page, "owner-goals");
  }

  // Leave no session behind: sign-in.spec.ts counts this person's sessions after its own sign-out.
  await page.getByTestId("sign-out").filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/login$/);
});
