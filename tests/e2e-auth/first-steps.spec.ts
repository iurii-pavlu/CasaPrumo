import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-51c on the real database: the owner adds a sprint, an objective and a key
 * result on «Первые шаги», marks it, changes it and removes it. The sprint lies
 * after every other one, so the sprint of Goals (and the specs that read it)
 * stays as it is.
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

/** Free dates after the last sprint, the same after a retry or a second local run. */
const freeDates = () =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ starts: string; ends: string }>(
      `select (greatest(max(ends_on), current_date) + 400)::text as starts,
              (greatest(max(ends_on), current_date) + 429)::text as ends from sprints`,
    );
    return rows[0]!;
  });

const journalOf = (name: string) =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ summary_ru: string }>(
      `select summary_ru from audit_events where section = 'goals' and summary_ru like $1 order by seq`,
      [`%${name}%`],
    );
    return rows.map((r) => r.summary_ru);
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/first-steps-db-${name}-${width}.png`, fullPage: true });
}

test("owner: a sprint, an objective and a key result from the page", async ({ page, context }, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once; the demo spec covers 390 px");
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.51" });
  const dates = await freeDates();
  const mark = `e2e ${dates.starts}`;

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await page.goto("/goals/first-steps");
  await expect(page.getByTestId("first-steps")).toBeVisible();
  await shoot(page, "plan");

  // A sprint.
  await page.getByTestId("steps-edit").click();
  await page.getByRole("button", { name: "Спринт", exact: true }).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByLabel("Название").fill(`Спринт ${mark}`);
  await drawer.getByLabel("Первый день").fill(dates.starts);
  await drawer.getByLabel("Последний день").fill(dates.ends);
  await drawer.getByTestId("steps-save").click();
  await expect(drawer).toHaveCount(0);
  const sprint = page.getByRole("region", { name: `Спринт ${mark}` });
  await expect(sprint).toContainText("впереди");

  // An objective and a key result in it.
  await sprint.getByRole("button", { name: "Цель", exact: true }).click();
  await drawer.getByLabel("По-русски").fill(`Цель ${mark}`);
  await drawer.getByTestId("steps-save").click();
  await expect(drawer).toHaveCount(0);
  await expect(sprint).toContainText(`Цель ${mark}`);
  await sprint.getByRole("button", { name: "Ключевой результат", exact: true }).click();
  await drawer.getByLabel("По-русски").fill(`Звонки ${mark}`);
  await drawer.getByLabel("Норма, число").fill("4");
  await drawer.getByTestId("steps-save").click();
  await expect(drawer).toHaveCount(0);
  await expect(sprint).toContainText("Выполнено 0 из 1");

  // The mark reaches the target: done, and the sprint is at 100 %.
  await sprint.getByRole("button", { name: new RegExp(`^Отметить прогресс: Звонки ${mark}`) }).click();
  await drawer.getByLabel("Новое значение").fill("4");
  await drawer.getByTestId("checkin-save").click();
  await expect(drawer).toHaveCount(0);
  await expect(sprint).toContainText("Выполнено 1 из 1");
  await expect(sprint).toContainText("100%");
  await shoot(page, "marked");

  // Saving the form as it was is not an error; a new target moves the progress.
  await sprint.getByRole("button", { name: `Изменить результат: Звонки ${mark}` }).click();
  await drawer.getByTestId("steps-save").click();
  await expect(drawer).toHaveCount(0);
  await sprint.getByRole("button", { name: `Изменить результат: Звонки ${mark}` }).click();
  await drawer.getByLabel("Норма, число").fill("8");
  await drawer.getByTestId("steps-save").click();
  await expect(drawer).toHaveCount(0);
  await expect(sprint).toContainText("50%");

  // Removed after a second question.
  await sprint.getByRole("button", { name: `Изменить цель: Цель ${mark}` }).click();
  await drawer.getByRole("button", { name: "Убрать цель" }).click();
  await drawer.getByTestId("steps-remove").click();
  await expect(drawer).toHaveCount(0);
  await expect(sprint).not.toContainText(`Цель ${mark}`);

  const journal = await journalOf(mark);
  expect(journal[0]).toContain("создан");
  expect(journal.at(-1)).toContain("убрана");
});
