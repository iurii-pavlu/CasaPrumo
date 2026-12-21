import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-29b (BACKEND §4.15) on the real database (the second server of
 * playwright.auth.config.ts, `CP_DATA_SOURCE=db`): the owner's Friday review
 * shows every key result's change over the week from the data, the week's
 * tasks, no Planner insights before Phase E, and saves the check-ins of all
 * key results in one go as `checkins` rows with the week's comment.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const MANUAL = "Лиды из рекламы для расчёта CAC";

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

const manualKr = () =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ id: string; current: number }>(
      `select id, current_value::int as current from key_results where label_ru = $1 and deleted_at is null limit 1`,
      [MANUAL],
    );
    return rows[0]!;
  });

const checkinsWithComment = (comment: string) =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ kr_id: string; value: number }>(
      `select kr_id, value::int as value from checkins where comment = $1`,
      [comment],
    );
    return rows;
  });

const krCount = () =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from key_results kr join objectives o on o.id = kr.objective_id
       where kr.deleted_at is null and o.deleted_at is null and o.sprint_id = (
         select id from sprints where starts_on <= (now() at time zone 'America/Sao_Paulo')::date
         order by starts_on desc limit 1)`,
    );
    return rows[0]!.n;
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b29b-${name}-${width}.png`, fullPage: true });
}

test("owner: the Friday review on the data, check-ins of every KR saved at once", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.30" });
  const manual = await manualKr();
  const value = manual.current + 2;
  const comment = `Semana revisada ${Date.now()}`;

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await page.goto("/goals/review");
  await expect(page.getByTestId("friday-review")).toBeVisible();
  await expect(page.getByTestId("review-live")).toBeVisible();
  await expect(page.getByTestId("review-insights")).toContainText("фаза E");
  await expect(page.getByTestId("review-deltas").getByRole("listitem")).toHaveCount(await krCount());
  await expect(page.getByTestId("review-tasks")).toBeVisible();
  await expect(page.getByTestId(`delta-${manual.id}`)).toBeVisible();
  await shoot(page, "review");

  const list = page.getByTestId("review-checkins");
  await list.getByLabel(`Значение: ${MANUAL}`).fill(String(value));
  await list.getByLabel("Комментарий к неделе").fill(comment);
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, "checkins");
  await page.setViewportSize({ width: 1440, height: 900 });
  await list.getByTestId("review-save").click();
  await expect(page.getByText(/Сохранены отметки по \d+ KR/)).toBeVisible();

  // One check-in per KR, all with the week's comment; the manual KR with the typed value.
  await expect.poll(async () => (await checkinsWithComment(comment)).length).toBe(await krCount());
  const saved = await checkinsWithComment(comment);
  expect(saved.find((c) => c.kr_id === manual.id)?.value).toBe(value);
  await expect(page.getByTestId(`delta-${manual.id}`)).toContainText(String(value));
});
