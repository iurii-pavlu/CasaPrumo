import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * A-34b: the content contractor (S-25, S-18). Own posts in the panel and in
 * the Social calendar, no client names, no company accounts or followers.
 */

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function asPerson(context: BrowserContext, role: string, personId?: string) {
  await context.addInitScript(
    ([r, p]) => {
      window.localStorage.setItem("cp:demo-role", r);
      if (p) window.localStorage.setItem("cp:demo-person", p);
    },
    [role, personId ?? ""] as const,
  );
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screens for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/contractor-${name}-${width}.png`, fullPage: true });
}

const isDesktop = (page: Page) => (page.viewportSize()?.width ?? 0) >= 768;

test("the content contractor's panel shows own posts and tasks, no campaigns", async ({ page, context }) => {
  const errors = collectErrors(page);
  await asPerson(context, "contractor", "contractor-content");
  await open(page, "/partner-panel");
  await expect(page.getByTestId("contractor-name")).toHaveText("Фрилансер по контенту: ваши публикации");
  await expect(page.getByTestId("contractor-post-kpi-published")).toContainText("1");
  await expect(page.getByTestId("contractor-post-kpi-views")).toContainText("1.340");
  await expect(page.getByTestId("contractor-post-kpi-reach")).toContainText("—");
  await expect(page.getByTestId("contractor-post-kpi-planned")).toContainText("3");
  for (const id of ["p-12", "p-13", "p-15", "p-17"])
    await expect(page.getByTestId(`contractor-post-${id}`)).toBeVisible();
  await expect(page.getByTestId("contractor-task-t8")).toBeVisible();
  await expect(page.getByTestId("contractor-task-t6")).toHaveCount(0);
  await expect(page.getByTestId("contractor-campaigns")).toHaveCount(0);
  await expect(page.getByTestId("contractor-kpis")).toHaveCount(0);
  await expect(page.getByTestId("contractor-download")).toHaveCount(0);

  const body = page.locator("body");
  for (const text of ["Beatriz", "IG03", "R$", "+55", "подписчик"])
    await expect(body).not.toContainText(text);
  if (!isDesktop(page)) {
    const bar = page.getByRole("navigation", { name: "Нижняя навигация" });
    for (const label of ["Моя панель", "Соцсети", "Цели"])
      await expect(bar.getByText(label, { exact: true })).toBeVisible();
  }
  await shoot(page, "content-panel");
  expect(errors).toEqual([]);
});

test("the content contractor's Social shows own posts only, read-only", async ({ page, context }) => {
  const errors = collectErrors(page);
  await asPerson(context, "contractor", "contractor-content");
  await open(page, "/partner-panel");
  await page.getByTestId("contractor-open-social").click();
  await expect(page).toHaveURL(/\/social$/);
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
  await expect(page.getByTestId("social-shared-note")).toContainText("только ваши публикации");
  await expect(page.getByRole("tab", { name: "Новый пост" })).toHaveCount(0);
  await expect(page.getByTestId("social-accounts")).toHaveCount(0);
  if (isDesktop(page)) {
    await expect(page.getByTestId("day-2026-12-07").getByTestId("post-chip")).toHaveCount(0);
    await expect(page.getByTestId("day-2026-12-09").getByTestId("post-chip")).toHaveCount(2);
    await expect(page.getByTestId("calendar-grid").locator('[data-status="draft"]')).toHaveCount(1);
  } else {
    await expect(page.getByTestId("calendar-list")).not.toContainText("Карнизы в BC");
    await expect(page.getByTestId("calendar-list").locator('[data-status="draft"]')).toHaveCount(1);
  }
  await shoot(page, "content-social");

  const opener = isDesktop(page) ? page.getByTestId("post-chip") : page.getByTestId("post-row");
  await opener.filter({ hasText: "Таймлапс монтажа" }).first().click();
  const drawer = page.getByTestId("post-drawer");
  await expect(drawer).toContainText("#0147");
  await expect(drawer).not.toContainText("Beatriz");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("tab", { name: "Статистика" }).click();
  await expect(page.getByTestId("social-followers")).toHaveCount(0);
  await expect(page.getByTestId("social-stats")).toContainText("Мои опубликованные посты");
  await expect(page.getByTestId("social-stats")).toContainText("1.340");
  await expect(page.getByTestId("social-stats")).not.toContainText("Карнизы в BC");
  expect(errors).toEqual([]);
});

test("the ad contractor has no Social, and the content contractor no campaigns", async ({
  page,
  context,
}) => {
  await asPerson(context, "contractor", "contractor-ads");
  await open(page, "/social");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("social-calendar")).toHaveCount(0);
});

test("the owner previews either contractor's panel", async ({ page, context }) => {
  const errors = collectErrors(page);
  await asPerson(context, "owner");
  await open(page, "/partner-panel");
  await expect(page.getByTestId("contractor-name")).toHaveText("Панель подрядчика: Фрилансер по рекламе");
  await page.getByTestId("contractor-pick-contractor-content").click();
  await expect(page).toHaveURL(/c=contractor-content/);
  await expect(page.getByTestId("contractor-name")).toHaveText("Панель подрядчика: Фрилансер по контенту");
  await expect(page.getByTestId("contractor-preview-note")).toContainText("только его публикации");
  await expect(page.getByTestId("contractor-post-kpi-views")).toContainText("1.340");
  await shoot(page, "content-owner-preview");
  expect(errors).toEqual([]);
});

test("the role switcher has one entry per contractor", async ({ page }) => {
  await open(page, "/goals");
  if (!isDesktop(page)) await page.getByRole("button", { name: "Ещё" }).click();
  else await page.getByTestId("demo-menu-button").click();
  const group = page.getByRole("group", { name: "Демо: смотреть как" });
  await group.getByRole("button", { name: "Подрядчик · контент" }).click();
  await expect(page).toHaveURL(/\/partner-panel$/);
  await expect(page.getByTestId("contractor-name")).toHaveText("Фрилансер по контенту: ваши публикации");
});
