import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-21 on the real database (`CP_DATA_SOURCE=db`): the owner loads the 14 questions and changes one,
 * records two answers seen on the phone (one with a screenshot), marks the checklist, opens the
 * screenshot and puts a record away. What it wrote is taken away again in `finally`.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const KEY = "marketing.ai_readiness";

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

/** Both widths of what the page shows now; nothing may stick out of the phone's screen. */
async function shoot(page: Page, name: string, testId?: string) {
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    const path = `test-results/screens/c21-${name}-${width}.png`;
    if (testId) await page.getByTestId(testId).first().screenshot({ path });
    else await page.screenshot({ path });
    if (width === 390)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
}

test("owner: the questions, two answers of the phone check and the checklist", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once and takes both widths");
  test.setTimeout(90_000);
  try {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.121" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    // Metrics before anything: no invented figures.
    await page.goto("/metrics?tab=channels");
    const card = page.getByTestId("ai-visibility");
    await expect(card).toContainText("Проверок ещё не было");
    await expect(card.getByTestId("ai-record")).toHaveCount(0);
    await shoot(page, "card-empty", "ai-visibility");
    await card.getByRole("link", { name: "Добавить вопросы" }).click();

    // The questions.
    await expect(page).toHaveURL(/\/settings\/marketing$/);
    const list = page.getByTestId("ai-prompts");
    await list.getByRole("button", { name: "Загрузить 14 вопросов" }).click();
    const questions = list.getByTestId("ai-prompt");
    await expect(questions).toHaveCount(14);
    await questions.first().getByRole("button").click();
    const promptForm = page.getByTestId("ai-prompt-form");
    await promptForm.getByLabel("Вопрос").fill("TV");
    await promptForm.getByRole("button", { name: "Сохранить" }).click();
    await expect(promptForm.getByText("Не короче 5 символов")).toBeVisible();
    await promptForm.getByLabel("Вопрос").fill("Quem instala varão de cortina em Blumenau?");
    await promptForm.getByRole("button", { name: "Сохранить" }).click();
    await expect(promptForm).toHaveCount(0);
    await expect(questions.first()).toContainText("Quem instala varão de cortina em Blumenau?");
    await questions.last().getByRole("button").click();
    await promptForm.getByRole("button", { name: "Больше не задавать" }).click();
    await expect(questions.last()).toContainText("выключен");
    await expect(list).toContainText("Задаём 13 из 14");
    await shoot(page, "prompts", "ai-prompts");

    // Two answers; the form moves on to the next question by itself.
    await page.goto("/metrics?tab=channels");
    await card.getByTestId("ai-record").click();
    const form = page.getByTestId("ai-check-form");
    await expect(form).toContainText("Осталось задать в этом месяце: 13 из 13");
    await form.getByLabel("Да", { exact: true }).check();
    await form.getByLabel("На каком месте").fill("2");
    await form.getByLabel("Кого ещё советует").fill("Cortinas Exemplo A\nDecor Exemplo B");
    await form.getByLabel("Отрывок ответа").fill("Casa Prumo aparece entre as opções da região.");
    await form
      .getByLabel("Скриншот")
      .setInputFiles({ name: "resposta.png", mimeType: "image/png", buffer: await page.screenshot() });
    await shoot(page, "check-form-db");
    await form.getByRole("button", { name: "Сохранить" }).click();
    await expect(form).toContainText("Осталось задать в этом месяце: 12 из 13");
    await expect(form.getByLabel("Да", { exact: true })).not.toBeChecked();
    await form.getByLabel("Нет", { exact: true }).check();
    await form.getByLabel("Кого ещё советует").fill("cortinas exemplo a");
    await form.getByRole("button", { name: "Сохранить" }).click();
    await expect(form).toContainText("Осталось задать в этом месяце: 11 из 13");
    await page.keyboard.press("Escape");

    await expect(card).toContainText("1 из 2 ответов");
    await expect(card.getByTestId("ai-rate")).toHaveText("50%");
    await expect(card).toContainText("Мало данных");
    await expect(card).toContainText("Кроме нас советуют 2 компании");

    // The checklist.
    const bing = card.getByRole("button", { name: /Bing Places/ });
    await expect(bing).toHaveAttribute("aria-pressed", "false");
    await bing.click();
    await expect(bing).toHaveAttribute("aria-pressed", "true");
    await shoot(page, "card", "ai-visibility");

    // The answers, the screenshot, and a record put away.
    await card.getByRole("button", { name: "Ответы ассистентов" }).click();
    const answers = page.getByTestId("ai-answer");
    await expect(answers).toHaveCount(2);
    await expect(answers.last()).toContainText("назвал нас, место 2");
    const link = answers.last().getByRole("link", { name: "Скриншот" });
    const picture = await page.request.get((await link.getAttribute("href"))!);
    expect(picture.status()).toBe(200);
    expect(picture.headers()["content-type"]).toBe("image/webp");
    await shoot(page, "answers");
    await answers.first().getByRole("button", { name: "Удалить запись" }).click();
    await page
      .getByRole("dialog", { name: "Удалить запись проверки?" })
      .getByRole("button", { name: "Удалить запись" })
      .click();
    await expect(answers).toHaveCount(1);

    const journal = await withOwnerDb((db) =>
      db.query<{ action: string }>(
        "select action from audit_events where entity_type = 'ai_visibility_run' order by seq desc limit 3",
      ),
    );
    expect(journal.rows.map((r) => r.action)).toEqual(["delete", "create", "create"]);
  } finally {
    await withOwnerDb(async (db) => {
      await db.query("delete from files where entity_type = 'ai_visibility_run'");
      await db.query("delete from ai_visibility_runs");
      await db.query("delete from ai_visibility_prompts");
      await db.query("delete from settings where key = $1", [KEY]);
    });
  }
});
