import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-28 (BACKEND §4.13) on the real database (the second server of
 * playwright.auth.config.ts, `CP_DATA_SOURCE=db`): Goals shows the KRs bound
 * to a metric as counted from the data, and the owner's check-in is saved on
 * the server: the typed value for a KR with no binding, the counted value for
 * a bound one, with confidence and comment, as `checkins` rows.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const MANUAL = "Лиды из рекламы для расчёта CAC";
const BOUND = "Отзывы 5★";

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

const krOf = (label: string) =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ id: string; target: number; current: number }>(
      `select id, target_value::int as target, current_value::int as current from key_results
       where label_ru = $1 and deleted_at is null limit 1`,
      [label],
    );
    return rows[0]!;
  });

const lastCheckin = (krId: string) =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ value: number; confidence: number; comment: string | null }>(
      `select value::int as value, confidence, comment from checkins where kr_id = $1 order by created_at desc limit 1`,
      [krId],
    );
    return rows[0] ?? null;
  });

const fiveStarReviews = () =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from reviews where rating = 5 and deleted_at is null
       and received_at >= ((select max(starts_on) from sprints where starts_on <= (now() at time zone 'America/Sao_Paulo')::date)::timestamp at time zone 'America/Sao_Paulo')
       -- A finished sprint stops counting with its last day (B-51b).
       and received_at < ((select ends_on + 1 from sprints where starts_on <= (now() at time zone 'America/Sao_Paulo')::date order by starts_on desc limit 1)::timestamp at time zone 'America/Sao_Paulo')`,
    );
    return rows[0]!.n;
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b28b-${name}-${width}.png`, fullPage: true });
}

test("owner: KRs from the data and a check-in saved on the server", async ({ page, context }, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.28" });
  const manual = await krOf(MANUAL);
  const bound = await krOf(BOUND);
  const value = manual.current + 1;

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await page.goto("/goals");
  await expect(page.getByTestId("goals-screen")).toBeVisible();

  // «Отзывы 5★» is counted from the reviews.
  const reviewsBar = page.getByRole("button", { name: `Отметить прогресс: ${BOUND}` });
  await expect(reviewsBar).toContainText(`${await fiveStarReviews()} / ${bound.target}`);
  await shoot(page, "goals");

  // A KR with no binding: the typed value is saved.
  await page.getByRole("button", { name: `Отметить прогресс: ${MANUAL}` }).click();
  const sheet = page.getByRole("dialog", { name: "Отметка по ключевому результату" });
  await sheet.getByLabel("Новое значение").fill(String(value));
  await sheet.getByLabel("Комментарий").fill("Campanha nova no Instagram");
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, "checkin");
  await page.setViewportSize({ width: 1440, height: 900 });
  await sheet.getByTestId("checkin-save").click();
  await expect(page.getByText("Отметка сохранена")).toBeVisible();
  await expect(page.getByRole("button", { name: `Отметить прогресс: ${MANUAL}` })).toContainText(
    `${value} / ${manual.target}`,
  );
  expect(await lastCheckin(manual.id)).toMatchObject({
    value,
    confidence: 7,
    comment: "Campanha nova no Instagram",
  });

  // A bound KR: the sheet says the value is counted, the check-in keeps the counted value.
  await reviewsBar.click();
  await expect(sheet.getByTestId("checkin-bound")).toBeVisible();
  await expect(sheet.getByLabel("Новое значение")).toHaveCount(0);
  await sheet.getByTestId("checkin-save").click();
  await expect(page.getByText("Отметка сохранена").first()).toBeVisible();
  await expect.poll(async () => (await lastCheckin(bound.id))?.value).toBe(await fiveStarReviews());
  await shoot(page, "goals-after");
});
