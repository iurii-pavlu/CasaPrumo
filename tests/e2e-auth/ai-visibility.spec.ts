import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-21 on the real database (`CP_DATA_SOURCE=db`): the owner loads the 14 questions and changes one,
 * records two answers seen on the phone (one with a screenshot), marks the checklist, opens the
 * screenshot and puts a record away. C-25: a second test saves an invented key, switches the
 * assistant on, changes the budget and reads a week the test wrote itself; no assistant is asked.
 * What the tests wrote is taken away again in `finally`.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const KEY = "marketing.ai_readiness";
const CAP = "marketing.ai_check_cap_usd_cents";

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
async function shoot(page: Page, name: string, testId?: string, task = "c21") {
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    const path = `test-results/screens/${task}-${name}-${width}.png`;
    if (testId) await page.getByTestId(testId).first().screenshot({ path });
    else await page.screenshot({ path });
    if (width === 390)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(OWNER);
  await page.getByLabel("Пароль").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Войти" }).click();
  await passSecondFactor(page, OWNER);
  await expect(page).not.toHaveURL(/\/login/);
}

test("owner: the questions, two answers of the phone check and the checklist", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once and takes both widths");
  test.setTimeout(90_000);
  try {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.121" });
    await signIn(page);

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

test("owner: a key goes in and never comes out, and a week that is not complete says why", async ({
  page,
  context,
}, info) => {
  test.skip(info.project.name !== "desktop-1440", "signs in as the owner once and takes both widths");
  test.setTimeout(90_000);
  const secret = "example-key-not-real-abcd";
  try {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.125" });
    await signIn(page);
    await page.goto("/metrics?tab=channels");
    const week = page.getByTestId("ai-auto");
    await expect(week).toContainText("Выключена: ни один ассистент не включён");
    await week.getByRole("link", { name: "Настроить автопроверку" }).click();

    // The key: refused when it is another assistant's, then saved, then switched on.
    const card = page.getByTestId("ai-auto-check");
    const chatgpt = card.getByTestId("ai-engine-chatgpt");
    await expect(chatgpt).toContainText("выключен, нет ключа");
    await expect(chatgpt.getByRole("button", { name: "Включить" })).toHaveCount(0);
    await chatgpt.getByRole("button", { name: "Ввести ключ" }).click();
    const form = page.getByTestId("ai-key-form");
    await form.getByLabel("Ключ API").fill("sk-ant-example-not-real");
    await form.getByRole("button", { name: "Сохранить" }).click();
    await expect(form.getByText("Это ключ другого ассистента")).toBeVisible();
    await form.getByLabel("Ключ API").fill(secret);
    await form.getByRole("button", { name: "Сохранить" }).click();
    await expect(form).toHaveCount(0);
    await expect(chatgpt).toContainText("Ключ ••••abcd");
    await chatgpt.getByRole("button", { name: "Включить" }).click();
    await expect(chatgpt).toContainText("включён");
    await expect(chatgpt.getByRole("button", { name: "Выключить" })).toBeVisible();

    // The budget.
    await card.getByLabel("Лимит на неделю, US$").fill("0");
    await card.getByRole("button", { name: "Сохранить" }).click();
    await expect(card.getByText("Сумма от 0,01 до 100")).toBeVisible();
    await card.getByLabel("Лимит на неделю, US$").fill("2,50");
    await card.getByRole("button", { name: "Сохранить" }).click();
    await expect(page.getByText("Лимит сохранён")).toBeVisible();
    await page.reload();
    await expect(card.getByLabel("Лимит на неделю, US$")).toHaveValue("2,50");
    expect(await page.content()).not.toContain(secret);
    await shoot(page, "auto-settings", "ai-auto-check", "c25");

    await page.goto("/metrics?tab=channels");
    await expect(week).toContainText("Включены: ChatGPT");

    // A week as the job writes it: ChatGPT answered once, then its key was refused.
    const stored = await withOwnerDb(async (db) => {
      await db.query(`
        insert into ai_visibility_prompts (text, lang, service, segment, position)
        values ('Quem instala cortineiro em Blumenau?', 'pt', 'Cortineiro', 'B2C', 1);
        insert into ai_visibility_weeks (week_start, status, engines, cost_usd_micros, cap_usd_micros, started_at, finished_at)
        values ('2026-12-28', 'incomplete',
          '[{"engine":"chatgpt","model":"chat-latest","planned":2,"answered":1,"error":"ACCESS_DENIED"}]',
          41000, 2500000, now(), now());
        insert into ai_visibility_runs (prompt_id, question, engine, ran_at, mentioned, position, competitors,
          excerpt, week_start, model, cited_urls, cost_usd_micros)
        select id, text, 'chatgpt', now(), true, 2, '{Cortinas Exemplo A}', 'Casa Prumo aparece na lista.',
          '2026-12-28', 'chat-latest', '{https://guia.example/cortinas}', 41000 from ai_visibility_prompts`);
      const { rows } = await db.query<{ key_enc: string; journal: string }>(
        `select key_enc, (select string_agg(summary_ru || diff::text, ' ') from audit_events
           where entity_type = 'ai_connection') as journal from ai_connections`,
      );
      return rows[0]!;
    });
    expect(stored.key_enc).toMatch(/^v1:/);
    expect(stored.journal).toContain("Автопроверка ChatGPT включена");
    expect(stored.journal).not.toContain(secret);

    await page.reload();
    await expect(week).toContainText("Автопроверка · неделя с 28/12");
    await expect(week).toContainText("не полностью");
    await expect(week.getByTestId("ai-auto-chatgpt")).toContainText("Ключ не подошёл. Без ответа 1 из 2");
    await expect(week.getByTestId("ai-auto-claude")).toContainText("выключен");
    // The phone checks do not count it.
    await expect(page.getByTestId("ai-visibility")).toContainText("Проверок ещё не было");
    await shoot(page, "auto-week-db", "ai-auto", "c25");
    await week.getByRole("button", { name: "Ответы автопроверки" }).click();
    await expect(page.getByTestId("ai-answer")).toContainText("авто");
    await expect(page.getByRole("link", { name: "guia.example" })).toBeVisible();
    await page.getByRole("button", { name: "Удалить запись" }).click();
    await page
      .getByRole("dialog", { name: "Удалить запись проверки?" })
      .getByRole("button", { name: "Удалить запись" })
      .click();
    await expect(page.getByTestId("ai-answer")).toHaveCount(0);

    // Without its key the assistant is off again.
    await page.goto("/settings/marketing");
    await expect(card).toContainText("Проверка недели с 28/12: US$ 0,05");
    await chatgpt.getByRole("button", { name: "Удалить ключ" }).click();
    await page
      .getByRole("dialog", { name: "Удалить ключ ChatGPT?" })
      .getByRole("button", { name: "Удалить ключ" })
      .click();
    await expect(chatgpt).toContainText("выключен, нет ключа");
  } finally {
    await withOwnerDb(async (db) => {
      await db.query("delete from ai_visibility_runs");
      await db.query("delete from ai_visibility_weeks");
      await db.query("delete from ai_visibility_prompts");
      await db.query("delete from ai_connections");
      await db.query("delete from settings where key = $1", [CAP]);
    });
  }
});
