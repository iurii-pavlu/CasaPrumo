import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-20 and C-23 on the real database: what Marketing → «Кампании» says about
 * ad spend read from Meta Ads and Google Ads. The rows are the ones the jobs
 * write (their own tests: tests/integration/marketing/ad-sync.test.ts);
 * nothing here talks to a platform.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const CODE = "CPE20";
const GOOGLE_CODE = "CPE23";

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

const cleanUp = () =>
  withOwnerDb(async (db) => {
    await db.query("delete from ad_platform_campaigns");
    await db.query("delete from ad_platform_sync");
    await db.query(
      "delete from ad_spend_daily where campaign_id in (select id from campaigns where code in ($1, $2))",
      [CODE, GOOGLE_CODE],
    );
    await db.query("delete from campaigns where code in ($1, $2)", [CODE, GOOGLE_CODE]);
  });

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

test("owner: sees that spend comes by itself, which campaign has no code, and why a read failed", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once");
  await cleanUp();
  try {
    await withOwnerDb(async (db) => {
      await db.query("insert into campaigns (code, name, channel) values ($1, 'Teste E2E C-20', 'meta')", [
        CODE,
      ]);
      await db.query(
        `insert into ad_spend_daily (campaign_id, date, spend_cents, impressions, clicks, conversations, source)
         select id, '2026-12-20', 4000, 2000, 40, 6, 'api' from campaigns where code = $1`,
        [CODE],
      );
      await db.query(
        "insert into ad_platform_sync (channel, last_ok_at, covered_through) values ('meta', now(), '2026-12-20')",
      );
      await db.query(
        `insert into ad_platform_campaigns (channel, external_id, name, recent_spend_cents, last_spend_day, last_seen_at)
         select 'meta', '603', 'Vídeo da loja', 1990, '2026-12-20', last_ok_at from ad_platform_sync`,
      );
    });
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.120" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    const openTab = async () => {
      await page.goto("/marketing");
      await page.getByRole("tab", { name: "Кампании" }).click();
    };
    const notes = page.getByTestId("ad-sync");
    await openTab();
    await expect(notes).toContainText("Meta Ads: автоматически, обновлено");
    await expect(notes).toContainText("данные по 20/12");
    await expect(notes).toContainText("Vídeo da loja");
    await expect(notes).toContainText("R$ 19,90");
    await shoot(page, "c20-db-working");

    // Correcting a day that came from Meta says the next read will replace it.
    await page.getByTestId("add-spend").click();
    const form = page.getByTestId("spend-form");
    await form.getByLabel("Кампания").selectOption({ label: `${CODE} · Teste E2E C-20` });
    await form.getByLabel("День").fill("2026-12-20");
    await expect(form.getByTestId("spend-saved-now")).toContainText("R$ 40,00 (автоматически)");
    await expect(form.getByTestId("spend-from-api")).toContainText("Последние 28 дней");
    await expect(form.getByTestId("spend-from-api")).not.toContainText("переписок");
    await shoot(page, "c20-db-day");

    await withOwnerDb((db) =>
      db.query(
        "update ad_platform_sync set error_code = 'ACCESS_DENIED', error_at = now(), left_out = 2, gone_days = 1, missing_cents = 12050, missing_days = 3, extra_cents = 3000, extra_days = 1",
      ),
    );
    await openTab();
    await expect(notes).toContainText("Доступ закрыт: ключ истёк");
    await expect(notes).toContainText("дней с нечитаемыми цифрами: 2");
    await expect(notes).toContainText("на R$ 120,50 меньше, чем в рекламном кабинете (дней: 3)");
    await expect(notes).toContainText("Обычно это удалённая кампания.");
    await expect(notes).toContainText("на R$ 30,00 больше, чем в рекламном кабинете (дней: 1)");
    await shoot(page, "c20-db-failed");

    // Google Ads has its own lines and its own number of days, whatever Meta's state is (C-23).
    await withOwnerDb(async (db) => {
      await db.query("delete from ad_platform_campaigns");
      await db.query("delete from ad_platform_sync where channel = 'meta'");
      await db.query(
        "insert into ad_platform_sync (channel, last_ok_at, covered_through) values ('meta', now(), '2026-12-20')",
      );
      await db.query(
        "insert into campaigns (code, name, channel) values ($1, 'Teste E2E C-23', 'google_ads')",
        [GOOGLE_CODE],
      );
      await db.query(
        `insert into ad_spend_daily (campaign_id, date, spend_cents, impressions, clicks, conversations, source)
         select id, '2026-12-20', 3724, 400, 16, null, 'api' from campaigns where code = $1`,
        [GOOGLE_CODE],
      );
      await db.query(
        `insert into ad_platform_sync (channel, last_ok_at, covered_through, missing_cents, missing_days)
         values ('google_ads', now(), '2026-12-20', 1950, 2)`,
      );
      await db.query(
        `insert into ad_platform_campaigns (channel, external_id, name, recent_spend_cents, last_spend_day, last_seen_at)
         select channel, '703', 'Pesquisa marca', 990, '2026-12-20', last_ok_at
         from ad_platform_sync where channel = 'google_ads'`,
      );
    });
    await openTab();
    await expect(notes).toContainText("Meta Ads: автоматически, обновлено");
    await expect(notes).toContainText("Google Ads: автоматически, обновлено");
    await expect(notes).toContainText(
      "Google Ads: в панели на R$ 19,50 меньше, чем в рекламном кабинете (дней: 2)",
    );
    // Google lists removed campaigns, so they are not given as the reason.
    await expect(notes).not.toContainText("удалённая кампания");
    await expect(notes).toContainText("Pesquisa marca");
    await expect(notes).toContainText("например «GA02 TV»");
    await shoot(page, "c23-db-both");

    await page.getByTestId("add-spend").click();
    await form.getByLabel("Кампания").selectOption({ label: `${GOOGLE_CODE} · Teste E2E C-23` });
    await form.getByLabel("День").fill("2026-12-20");
    await expect(form.getByTestId("spend-from-api")).toContainText("Последние 35 дней");
    await expect(form.getByTestId("spend-from-api")).toContainText("Это не касается переписок");
    await shoot(page, "c23-db-day");

    await withOwnerDb((db) =>
      db.query(
        "update ad_platform_sync set error_code = 'CONFIG_INVALID', error_at = now() where channel = 'google_ads'",
      ),
    );
    await openTab();
    await expect(notes).toContainText("Google Ads: расход не загружается с");
    await expect(notes).toContainText("не все ключи этой платформы");
    await shoot(page, "c23-db-failed");
  } finally {
    await cleanUp();
  }
});
