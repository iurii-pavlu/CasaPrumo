import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-19a (BACKEND §4.5): on the real database (`CP_DATA_SOURCE=db`) the owner's
 * quote shows the margin made from the database's pay models, settings and
 * stock, recomputed live; the ad cost is marked as not connected yet. B-19b:
 * a `margin.rules` row that does not parse leaves the quote working and the
 * margin card says the margin is not available.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

/** A broken `margin.rules` row of this spec, removed again in `finally`. */
const BAD_VERSION = 9_919;

async function withOwnerDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

const removeBadRules = () =>
  withOwnerDb((db) =>
    db.query("delete from settings where key = 'margin.rules' and version = $1", [BAD_VERSION]),
  );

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
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);

  // The code is accepted before the next page opens: a navigation now would cancel it.
  await expect(page).not.toHaveURL(/\/login/);

  await page.goto("/orders/quote/0151");
  const card = page.getByTestId("margin-card");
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

  // B-48b: with the consumables estimate at R$ 0 the card says the materials are not counted,
  // instead of showing a margin that is too high as exact.
  const saved = await withOwnerDb((db) =>
    db.query<{ code: string; cents: number }>("select code, consumables_est_cents as cents from services"),
  );
  await withOwnerDb((db) => db.query("update services set consumables_est_cents = 0"));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await expect(card).toContainText("Расходники: не посчитаны");
    await expect(card.getByTestId("margin-no-consumables")).toContainText("настоящая маржа ниже");
    await shoot(page, "margin-no-consumables");
  } finally {
    await withOwnerDb(async (db) => {
      for (const r of saved.rows)
        await db.query("update services set consumables_est_cents = $2 where code = $1", [r.code, r.cents]);
    });
  }

  // B-19b: a broken margin setting no longer takes the whole quote screen down.
  await removeBadRules();
  await withOwnerDb((db) =>
    db.query(
      `insert into settings (key, value, version, effective_from) values ('margin.rules', '{"taxBp": -1}', $1, '2020-01-01')`,
      [BAD_VERSION],
    ),
  );
  try {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.reload();
      await expect(page.getByTestId("margin-unavailable")).toContainText("Маржа не посчитана");
      await expect(page.getByRole("button", { name: /^Срочно/ })).toBeVisible();
      await page.screenshot({
        path: `test-results/screens/b19b-margin-unavailable-${width}.png`,
        fullPage: true,
      });
    }
  } finally {
    await removeBadRules();
  }
});
