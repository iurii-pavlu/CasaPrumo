import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-19a (BACKEND §4.5): on the real database (`CP_DATA_SOURCE=db`) the owner's
 * quote shows the margin made from the database's pay models, settings and
 * stock, recomputed live; the ad cost is marked as not connected yet.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b19a-${name}-${width}.png`, fullPage: true });
}

test("owner: the quote's margin comes from the database and follows the edits", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.23" });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);

  await expect(page).not.toHaveURL(/\/login/);

  await page.goto("/orders/quote/0151");
  const card = page.getByTestId("margin-card");
  if (
    !(await card.waitFor({ timeout: 10_000 }).then(
      () => true,
      () => false,
    ))
  )
    console.log("[b19a debug]", page.url(), errors, (await page.locator("body").innerText()).slice(0, 800));
  await expect(card).toBeVisible();
  await expect(card).toContainText("Реклама: расходы ещё не подключены");
  const value = card.getByTestId("margin-value");
  await expect(value).toHaveText(/^−?R\$ [\d.]+ · −?\d+%$/);
  const before = await value.textContent();

  // «Срочно» raises the revenue, so the margin is recomputed at once (nothing is saved).
  await page.getByRole("button", { name: /^Срочно/ }).click();
  await expect(value).not.toHaveText(before ?? "");
  await shoot(page, "margin");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByText("Маржа (только вы)").click();
  await expect(page.getByTestId("margin-collapsed").getByTestId("margin-rows")).toContainText(
    "Реклама: расходы ещё не подключены",
  );
  await shoot(page, "margin");
});
