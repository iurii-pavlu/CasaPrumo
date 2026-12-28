import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-24 on the real database: what the site card of Marketing says before there
 * is a site, with visits, and when the read fails. The rows are the ones the
 * job writes (its own tests: tests/integration/marketing/web-traffic.test.ts);
 * nothing here talks to Google.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";

test.use({ baseURL: `http://localhost:${DB_PORT}` });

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
const run = (...queries: string[]) =>
  withOwnerDb(async (db) => {
    for (const query of queries) await db.query(query);
  });
const cleanUp = () => run("delete from web_traffic_daily", "delete from web_traffic_sync");

async function shoot(page: Page, name: string) {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${name} at ${width}`).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `test-results/screens/${name}-${width}.png`, fullPage: true });
  }
}

test("owner: sees that there is no site yet, then its visits, then why they stopped", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once");
  await cleanUp();
  try {
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.124" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    const card = page.getByTestId("city-card");
    await page.goto("/marketing");
    await expect(card.getByTestId("no-site")).toContainText("Сайта пока нет");
    await expect(card.getByTestId("site-figures")).toHaveCount(0);
    await shoot(page, "c24-db-none");

    // Connected, but Google has not counted a visit.
    await run(
      "insert into web_traffic_sync (last_ok_at, covered_through) values (now(), (now() at time zone 'America/Sao_Paulo')::date - 1)",
    );
    await page.reload();
    await expect(card).toContainText("не видел ни одного визита");
    await expect(card.getByTestId("site-visits")).toHaveText("—");
    await shoot(page, "c24-db-empty");

    // The same figures every day, so any week of the period selector shows the same sums.
    await run(
      `insert into web_traffic_daily (date, sessions, whatsapp_clicks, ai_sessions, ai_whatsapp_clicks)
       select d::date, 30, 3, 2, 1
       from generate_series(date '2026-11-01', (now() at time zone 'America/Sao_Paulo')::date - 1, interval '1 day') d`,
    );
    await page.reload();
    await expect(card.getByTestId("site-visits")).toHaveText("210");
    await expect(card.getByTestId("site-clicks")).toHaveText("21");
    await expect(card.getByTestId("site-conversion")).toHaveText("10,0%");
    await expect(card.getByTestId("site-ai")).toHaveText("14");
    await expect(card.getByTestId("site-fresh")).toContainText("Обновлено");
    await shoot(page, "c24-db-visits");
    await page.getByRole("button", { name: "Блуменау", exact: true }).click();
    await expect(card).toContainText("Сайт считается целиком, не по городам.");
    await expect(card.getByTestId("site-visits")).toHaveText("210");

    await run(
      "update web_traffic_sync set error_code = 'ACCESS_DENIED', error_at = now(), left_out = 2",
      "update web_traffic_daily set whatsapp_clicks = null, ai_whatsapp_clicks = null",
    );
    await page.reload();
    await expect(card).toContainText("Визиты не загружаются с");
    await expect(card).toContainText("у сервисного аккаунта нет прав");
    await expect(card).toContainText("Google не отдал цифры: 2");
    // Unknown presses are a dash, not a zero.
    await expect(card.getByTestId("site-clicks")).toHaveText("—");
    await expect(card.getByTestId("site-conversion")).toHaveText("—");
    await shoot(page, "c24-db-failed");
  } finally {
    await cleanUp();
  }
});
