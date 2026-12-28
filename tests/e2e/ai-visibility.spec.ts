import { expect, test, type Page } from "./fixtures";

/**
 * C-21 and C-25 in the demo: the card, the check form's rules, the questions and the weekly check;
 * nothing is saved.
 */

const shoot = (page: Page, name: string, task = "c21") =>
  page.screenshot({ path: `test-results/screens/${task}-${name}-${page.viewportSize()?.width}.png` });

test("the card opens the plan and the answers, and the form checks itself", async ({ page }) => {
  await page.goto("/metrics?tab=channels");
  const card = page.getByTestId("ai-visibility");
  await expect(card).toContainText("0 из 56 ответов");
  await expect(card.getByTestId("ai-readiness").getByRole("listitem")).toHaveCount(6);
  await expect(card.getByRole("button", { name: /Одинаковые название/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await card.getByRole("button", { name: "План канала" }).click();
  await expect(page.getByTestId("ai-drawer")).toContainText("Apple Business Connect");
  await expect(page.getByTestId("ai-drawer")).not.toContainText("Сверить название");
  await page.keyboard.press("Escape");
  await card.getByRole("button", { name: "Ответы ассистентов" }).click();
  await expect(page.getByTestId("ai-answer")).toHaveCount(2);
  await page.keyboard.press("Escape");

  await card.getByTestId("ai-record").click();
  const form = page.getByTestId("ai-check-form");
  await expect(form.locator("select").last().locator("option")).toHaveCount(14);
  await expect(form.getByLabel("На каком месте")).toHaveCount(0);
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form.getByText("Выберите ответ")).toBeVisible();
  await form.getByLabel("Да", { exact: true }).check();
  await form.getByLabel("На каком месте").fill("0");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form.getByText("Проверьте значение")).toBeVisible();
  await form.getByLabel("На каком месте").fill("2");
  await shoot(page, "check-form");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form.getByText("В демо проверка не сохраняется")).toBeVisible();
});

test("the weekly check stands apart from the phone checks and says what is missing", async ({ page }) => {
  await page.goto("/metrics?tab=channels");
  const auto = page.getByTestId("ai-auto");
  await expect(auto).toContainText("Автопроверка · неделя с 07/12");
  await expect(auto).toContainText("авто");
  await expect(auto).toContainText("не полностью");
  await expect(auto).toContainText("1 из 27 ответов");
  await expect(auto).toContainText("ответов 27 из 28");
  await expect(auto.getByTestId("ai-auto-chatgpt")).toContainText("1 из 14");
  await expect(auto.getByTestId("ai-auto-gemini")).toContainText("только на телефоне");
  await expect(auto.getByTestId("ai-auto-claude")).toContainText("выключен");
  await auto.scrollIntoViewIfNeeded();
  await shoot(page, "auto-week", "c25");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );

  await auto.getByRole("button", { name: "Ответы автопроверки" }).click();
  const answers = page.getByTestId("ai-answer");
  await expect(answers).toHaveCount(2);
  await expect(answers.first()).toContainText("назвал нас, место 3");
  const source = answers.first().getByRole("link", { name: "guia.example" });
  await expect(source).toHaveAttribute("href", "https://guia.example/cortinas-blumenau");
  await expect(source).toHaveAttribute("rel", "noopener noreferrer nofollow");
  await shoot(page, "auto-answers", "c25");
});

test("a manager reads the card; the checklist and the questions are the owner's", async ({
  page,
  context,
}) => {
  await context.addInitScript(() => window.localStorage.setItem("cp:demo-role", "manager"));
  await page.goto("/metrics?tab=channels");
  const card = page.getByTestId("ai-visibility");
  await expect(card.getByTestId("ai-readiness").getByRole("listitem")).toHaveCount(6);
  await expect(card.getByTestId("ai-readiness").getByRole("button")).toHaveCount(0);
  await expect(card.getByRole("link", { name: "Изменить вопросы" })).toHaveCount(0);
  await expect(card.getByRole("link", { name: "Настроить автопроверку" })).toHaveCount(0);
});

test("Settings → «Маркетинг» lists the 14 questions, in both languages of the panel", async ({
  page,
  context,
}) => {
  await page.goto("/settings/marketing");
  const card = page.getByTestId("ai-prompts");
  await expect(card.getByTestId("ai-prompt")).toHaveCount(14);
  await expect(card).toContainText("В демо список только для просмотра");
  await expect(card.getByRole("button")).toHaveCount(0);
  const auto = page.getByTestId("ai-auto-check");
  await expect(auto.getByText("выключен, нет ключа")).toHaveCount(3);
  await expect(auto.getByTestId("ai-engine-gemini")).toContainText("только на телефоне");
  await expect(auto.getByRole("button")).toHaveCount(0);
  await auto.scrollIntoViewIfNeeded();
  await shoot(page, "auto-settings-demo", "c25");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: page.url() }]);
  await page.reload();
  await expect(card).toContainText("Perguntas para os assistentes de IA");
  await expect(auto).toContainText("Verificação automática semanal");
});
