import { execFileSync } from "node:child_process";
import { expect, test } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * The Vercel test deployment (docs/VERCEL_TEST.md): the database server of this run is started
 * with VERCEL=1 (playwright.auth.config.ts), as Vercel would. Settings says what does not run
 * there, so the example «Server» and «Backups» tabs are not taken as live.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

test.beforeAll(() => {
  // sign-in.spec.ts gives the owner a new password by the reset link; back to the known one.
  execFileSync(process.execPath, ["--import", "./scripts/ts-paths.mts", "scripts/set-password.mts", OWNER], {
    input: `${E2E_PASSWORD}\n`,
    stdio: ["pipe", "inherit", "inherit"],
  });
});

test("owner: Settings on the test deployment says what is not available", async ({ page, context }, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once; 390 px is taken below");
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.27" });
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await expect(page).not.toHaveURL(/\/login/);

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const tab of ["server", "backups"]) {
      await page.goto(`/settings/${tab}`);
      const notice = page.getByTestId("test-deployment-notice");
      await expect(notice).toContainText("Тестовая версия на Vercel с тестовой базой");
      await expect(notice).toContainText("резервные копии");
      await page.screenshot({
        path: `test-results/screens/vercel-test-settings-${tab}-${width}.png`,
        fullPage: true,
      });
    }
  }

  // Only Settings carries it: the working screens stay as they are.
  await page.goto("/goals");
  await expect(page.getByTestId("test-deployment-notice")).toHaveCount(0);
});
