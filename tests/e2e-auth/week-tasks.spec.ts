import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-29a (BACKEND §4.14) on the real database (the second server of
 * playwright.auth.config.ts, `CP_DATA_SOURCE=db`): the owner adds a task of
 * the week on Goals and moves it on; both are saved on the server (`tasks`
 * row, its status and done time) and journaled in Goals.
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

const ownerId = () =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ id: string }>(`select id from users where email = $1`, [OWNER]);
    return rows[0]!.id;
  });

const taskByTitle = (title: string) =>
  withOwnerDb(async (db) => {
    const { rows } = await db.query<{ id: string; status: string; done: boolean; journal: number }>(
      `select t.id, t.status, t.done_at is not null as done,
         (select count(*)::int from audit_events a where a.entity_type = 'task' and a.entity_id = t.id::text) as journal
       from tasks t where t.title_ru = $1 and t.deleted_at is null`,
      [title],
    );
    return rows[0] ?? null;
  });

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b29a-${name}-${width}.png`, fullPage: true });
}

test("owner: a task of the week added and moved on, saved on the server", async ({ page, context }, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  // Its own client address, so this sign-in shares no rate-limit window with the other specs.
  await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.29" });
  const owner = await ownerId();
  const title = `Ligar para o showroom ${Date.now()}`;

  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await page.goto("/goals");
  const board = page.getByTestId("week-tasks");
  await expect(board).toBeVisible();

  // The owner's own list is there even before their first task.
  await board.getByTestId(`task-add-${owner}`).click();
  await board.getByLabel("Новая задача").fill(title);
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, "add");
  await page.setViewportSize({ width: 1440, height: 900 });
  await board.getByTestId("task-add-save").click();
  await expect(page.getByText("Задача добавлена")).toBeVisible();
  await expect(board).toContainText(title);
  await expect.poll(async () => (await taskByTitle(title))?.status).toBe("todo");
  const { id } = (await taskByTitle(title))!;

  // Not started → in progress → done, each saved.
  const task = board.getByTestId(`task-${id}`);
  await task.click();
  await expect(task).toContainText("в работе");
  await expect.poll(async () => (await taskByTitle(title))?.status).toBe("in_progress");
  await task.click();
  await expect(task).toContainText("готово");
  await expect.poll(async () => (await taskByTitle(title))?.done).toBe(true);
  expect((await taskByTitle(title))!.journal).toBe(3);

  // After a reload the task is still done: it comes from the server, not the page.
  await page.reload();
  await expect(page.getByTestId(`task-${id}`)).toContainText("готово");
  await shoot(page, "done");
});
