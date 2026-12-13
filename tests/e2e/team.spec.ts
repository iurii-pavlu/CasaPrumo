import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/** A-29: Team (S-15) — list and person card. */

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

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screenshots for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screenshots/team-${name}-${width}.png`, fullPage: true });
}

test("lists the team without rankings", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/team");
  await expect(page.getByTestId("team-summary")).toHaveText("4 человека · рейтинг между людьми выключен");
  const list = page.getByTestId("team-list");
  await expect(list.getByRole("listitem")).toHaveCount(4);
  await expect(list.getByRole("listitem").first()).toContainText("Iurii");
  const installer = list.getByRole("link", { name: "Открыть карточку: Мастер 1" });
  await expect(installer).toContainText("Pleno");
  await expect(installer).toContainText("11 / 30 заказов");
  await expect(installer).toContainText("Работает");
  await expect(list).not.toContainText("#1");
  await shoot(page, "list");
  expect(errors).toEqual([]);
});

test("the person card shows target, stats, skills, pay model and tools", async ({ page }) => {
  const errors = collectErrors(page);
  await open(page, "/team");
  await page.getByRole("link", { name: "Открыть карточку: Мастер 1" }).click();
  await expect(page).toHaveURL(/\/team\/installer-1$/);
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
  const card = page.getByTestId("person-card");
  await expect(card.getByRole("heading", { level: 1 })).toHaveText("Мастер 1");
  await expect(page.getByTestId("person-target")).toContainText("11 / 30 заказов");

  const stats = page.getByTestId("person-stats");
  await expect(stats).toContainText("R$ 6.050");
  await expect(stats).toContainText("R$ 550");
  await expect(stats).toContainText("4,8");
  await expect(stats).toContainText("5 отзывов");
  await expect(stats).toContainText("91%");

  const skills = page.getByTestId("person-skills");
  await expect(skills.getByRole("row", { name: /Карнизы/ })).toContainText("подтверждён");
  await expect(skills.getByRole("row", { name: /Гипсокартон/ })).toContainText("ещё 2");

  const pay = page.getByTestId("person-pay");
  await expect(pay).toContainText("MEI-субподряд · % от каждой работы");
  await expect(pay).toContainText("действует с 01/11/2026");
  await expect(pay.getByRole("link", { name: "Выплаты в Финансах" })).toHaveAttribute(
    "href",
    "/finance?tab=payouts",
  );
  await expect(page.getByTestId("person-tools")).toContainText("Перфоратор Bosch");
  await expect(page.getByTestId("person-tools")).not.toContainText("Лобзик");
  await shoot(page, "card");

  await card.getByRole("link", { name: "Команда", exact: true }).click();
  await expect(page).toHaveURL(/\/team$/);
  expect(errors).toEqual([]);
});

test("external people have no grade or stats", async ({ page }) => {
  await open(page, "/team/accountant");
  await expect(page.getByTestId("person-no-stats")).toBeVisible();
  await expect(page.getByTestId("person-skills")).toHaveCount(0);
});

test("shows in Portuguese", async ({ page }) => {
  await open(page, "/team/installer-1");
  await page.getByRole("button", { name: "PT", exact: true }).click();
  await expect(page.getByTestId("person-skills")).toContainText("Matriz de habilidades");
  await expect(page.getByTestId("person-stats")).toContainText("Ticket médio");
});

for (const role of ["manager", "accountant"]) {
  test(`the ${role} does not see Team`, async ({ page, context }) => {
    await asRole(context, role);
    await page.goto("/team/installer-1");
    await expect(page.getByTestId("no-access")).toBeVisible();
    await expect(page.getByTestId("person-card")).toHaveCount(0);
  });
}
