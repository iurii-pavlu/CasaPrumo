import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/** A-32: Social — calendar, composer with per-network warnings, stats, connected accounts. */

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function asRole(context: BrowserContext, role: string) {
  await context.addInitScript((r) => window.localStorage.setItem("cp:demo-role", r), role);
}

async function openSocial(page: Page, path = "/social") {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** PR screenshots at 390 and 1440 px (CI uploads test-results/screens). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/social-${name}-${width}.png`, fullPage: true });
}

const isDesktop = (page: Page) => (page.viewportSize()?.width ?? 0) >= 768;

test("the calendar opens on December 2026 with posts; drafts are dashed; accounts show their limits", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await openSocial(page);
  await expect(page.getByTestId("section-title")).toHaveText("Соцсети");
  await expect(page.getByTestId("calendar-month")).toHaveText("Декабрь 2026");
  if (isDesktop(page)) {
    const today = page.getByTestId("day-2026-12-07");
    await expect(today).toContainText("сегодня");
    await expect(today.getByTestId("post-chip")).toHaveCount(1);
    await expect(page.getByTestId("day-2026-12-09").getByTestId("post-chip")).toHaveCount(2);
    await expect(page.getByTestId("calendar-grid").locator('[data-status="draft"]')).toHaveCount(3);
  } else {
    await expect(page.getByTestId("calendar-list")).toContainText("Карнизы в BC");
    await expect(page.getByTestId("calendar-list").locator('[data-status="draft"]')).toHaveCount(3);
  }

  const accounts = page.getByTestId("social-accounts");
  await expect(accounts).toContainText("Google Business: ждём доступ к API");
  await expect(accounts).toContainText("TikTok: только приватно до аудита");
  await expect(page.getByTestId("account-instagram")).toContainText("1.284 подписчика");
  await expect(page.getByTestId("account-instagram")).toContainText("Мок · ждёт ключи");
  await shoot(page, "calendar");
  expect(errors).toEqual([]);
});

test("a post opens its card with text and stats; the TikTok draft says it is private", async ({ page }) => {
  await openSocial(page);
  const opener = isDesktop(page) ? page.getByTestId("post-chip") : page.getByTestId("post-row");
  await opener.filter({ hasText: "Карнизы в BC" }).click();
  const drawer = page.getByTestId("post-drawer");
  await expect(drawer).toContainText("Dois trilhos no cortineiro");
  await expect(page.getByTestId("post-stats")).toContainText("640");
  await shoot(page, "post");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  // Wait for the closing sheet to leave, or the next click lands on its overlay.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Esc closes the drawer only; the shell must not also leave Social.
  await expect(page).toHaveURL(/\/social/);

  await opener.filter({ hasText: "Таймлапс для TikTok" }).click();
  await expect(page.getByTestId("post-private")).toBeVisible();
  await expect(drawer).toContainText("Статистика появится после публикации");
});

test("months move back and forth", async ({ page }) => {
  await openSocial(page);
  await page.getByRole("button", { name: "Предыдущий месяц" }).click();
  await expect(page.getByTestId("calendar-month")).toHaveText("Ноябрь 2026");
  await page.getByRole("button", { name: "Следующий месяц" }).click();
  await page.getByRole("button", { name: "Следующий месяц" }).click();
  await expect(page.getByTestId("calendar-month")).toHaveText("Январь 2027");
});

test("the composer warns per network and schedules a post into the calendar", async ({ page }) => {
  const errors = collectErrors(page);
  await openSocial(page, "/social?tab=compose");
  const composer = page.getByTestId("social-composer");
  await composer.getByRole("button", { name: "Запланировать" }).click();
  await expect(composer).toContainText("Выберите хотя бы одну соцсеть.");

  for (const name of ["Instagram", "Google Business", "TikTok", "YouTube"]) {
    await composer.getByLabel(name).check();
  }
  await expect(composer).toContainText("TikTok: только приватно до аудита");
  await expect(composer).toContainText("Google Business: ждём доступ к API");
  await expect(composer).toContainText("YouTube: у загрузок дневная квота API");

  await composer
    .getByLabel("Текст поста (PT-BR, видят клиенты)")
    .fill("Natal com a casa pronta: agende a sua instalação.");
  await composer.getByLabel(/Cláudia/).check();
  await expect(composer).toContainText("нет согласия клиента: такой пост нельзя");
  await composer.getByLabel(/Cláudia/).uncheck();
  await composer.getByRole("button", { name: "Запланировать" }).click();
  await expect(composer).toContainText("TikTok: нужно видео.");
  await composer.getByLabel(/таймлапс монтажа/).check();
  await expect(page.getByTestId("composer-error")).toHaveCount(0);
  await composer.getByLabel("Дата").fill("2026-12-15");
  await shoot(page, "compose");
  await composer.getByRole("button", { name: "Запланировать" }).click();

  await expect(page).toHaveURL(/\/social$/);
  await expect(page.getByText("Запланировано 4 поста")).toBeVisible();
  const added = isDesktop(page)
    ? page.getByTestId("day-2026-12-15").getByTestId("post-chip")
    : page.getByTestId("post-row").filter({ hasText: "Natal com a casa pronta" });
  await expect(added).toHaveCount(4);
  expect(errors).toEqual([]);
});

test("stats agree with Marketing for 30/11–06/12 and list post counters", async ({ page }) => {
  const errors = collectErrors(page);
  await openSocial(page, "/social?tab=stats");
  await expect(page.getByTestId("week-instagram")).toContainText("3 поста · охват 4.210");
  await expect(page.getByTestId("week-facebook")).toContainText("2 поста · охват 820");
  await expect(page.getByTestId("week-googleBusiness")).toContainText("1 пост · охват 310");
  await expect(page.getByTestId("social-stats")).toContainText("5.340");
  await expect(page.getByTestId("followers-instagram")).toContainText("1.284");
  const list = page.getByTestId(isDesktop(page) ? "stats-table" : "stats-cards");
  await expect(list).toContainText("До/после: ТВ и полка");
  await page.getByRole("button", { name: "TikTok", exact: true }).click();
  await expect(page.getByTestId("stats-empty")).toBeVisible();
  await page.getByRole("button", { name: "Все", exact: true }).click();
  await shoot(page, "stats");

  await page.goto("/marketing");
  await page.waitForLoadState("networkidle");
  expect(errors).toEqual([]);
});

test("the manager reads Social but cannot schedule", async ({ page, context }) => {
  await asRole(context, "manager");
  await openSocial(page, "/social?tab=compose");
  await expect(page.getByTestId("composer-read-only")).toBeVisible();
  await expect(page.getByRole("button", { name: "Запланировать" })).toBeDisabled();
  await expect(page.getByTestId("social-accounts")).not.toContainText("Настройки → Интеграции");
});

test("the accountant does not see Social", async ({ page, context }) => {
  await asRole(context, "accountant");
  await page.goto("/social");
  await expect(page.getByTestId("no-access")).toBeVisible();
});

test("Portuguese labels", async ({ page }) => {
  await openSocial(page);
  await page.getByRole("button", { name: "PT", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Calendário" })).toBeVisible();
  await expect(page.getByTestId("calendar-month")).toHaveText("Dezembro de 2026");
});
