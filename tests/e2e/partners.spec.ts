import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/** A-30: Partners — table, KR that agrees with Goals, partner card, "+ Партнёр". */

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

async function openPartners(page: Page, path = "/partners") {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

/** Saved under test-results/screenshots for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screenshots/partners-${name}-${width}.png`, fullPage: true });
}

/** The table on desktop, the cards on phones. */
function list(page: Page) {
  const width = page.viewportSize()?.width ?? 0;
  return page.getByTestId(width >= 768 ? "partners-table" : "partners-cards");
}

test("the KR says 2 / 5, as on Goals, and the list shows orders and revenue", async ({ page }) => {
  const errors = collectErrors(page);
  await openPartners(page);
  await expect(page.getByTestId("partners-kr")).toContainText("2 / 5");
  const partners = list(page);
  await expect(partners).toContainText("Studio Linha");
  await expect(partners).toContainText("R$ 700");
  await expect(partners).toContainText("Bruna Teixeira Arquitetura");
  await expect(partners).toContainText("Persianas Sul");
  await expect(partners).toContainText("10%");
  if ((page.viewportSize()?.width ?? 0) >= 768) {
    await expect(partners.locator("tfoot tr")).toContainText("R$ 850");
  }
  await shoot(page, "list");

  await page.goto("/goals");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("2 / 5").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("the city tab filters the list; the KR stays company-wide", async ({ page }) => {
  await openPartners(page);
  await page.getByRole("button", { name: "Балнеариу-Камбориу", exact: true }).click();
  await expect(list(page)).toContainText("Casa Mar Decor");
  await expect(list(page)).not.toContainText("Studio Linha");
  await expect(page.getByTestId("partners-kr")).toContainText("2 / 5");
});

test("a partner opens its card with terms, orders and the B2B price list", async ({ page }) => {
  const errors = collectErrors(page);
  await openPartners(page);
  await list(page)
    .getByRole("link", { name: /Studio Linha/ })
    .click();
  await expect(page).toHaveURL(/\/partners\/studio-linha$/);
  const card = page.getByTestId("partner-card");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("partner-commission")).toHaveText("10%");
  await expect(page.getByTestId("partner-orders")).toContainText("#0152 · Studio Linha");
  await expect(page.getByTestId("partner-orders")).toContainText("#0130 · Larissa");
  await expect(page.getByTestId("partner-revenue")).toHaveText("R$ 700");
  await expect(page.getByTestId("partner-price-list")).toContainText("R$ 320");
  await shoot(page, "card");
  await page.getByRole("link", { name: "Партнёры", exact: true }).first().click();
  await expect(page).toHaveURL(/\/partners$/);
  expect(errors).toEqual([]);
});

test("a prospect has no terms yet", async ({ page }) => {
  await openPartners(page, "/partners/cortinas-vale");
  await expect(page.getByTestId("partner-no-terms")).toBeVisible();
});

test("the owner adds a partner with a commission", async ({ page }) => {
  await openPartners(page);
  await page.getByTestId("add-partner").click();
  const form = page.getByTestId("new-partner-form");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(form).toContainText("Укажите название");
  await form.getByLabel("Название").fill("Ateliê Ponto");
  await form.getByLabel("Контакт").fill("Renata");
  await form.getByLabel("Телефон").fill("(47) 3322-1100");
  await form.getByLabel("Комиссия, %").fill("7,5");
  await shoot(page, "form");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(list(page)).toContainText("Ateliê Ponto");
  await expect(list(page)).toContainText("7,5%");
  await expect(page.getByTestId("partners-kr")).toContainText("2 / 5");

  await list(page)
    .getByRole("link", { name: /Ateliê Ponto/ })
    .click();
  await expect(page.getByTestId("partner-commission")).toHaveText("7,5%");
});

test("the manager adds partners but does not set terms", async ({ page, context }) => {
  await asRole(context, "manager");
  await openPartners(page);
  await page.getByTestId("add-partner").click();
  const form = page.getByTestId("new-partner-form");
  await expect(page.getByTestId("terms-owner-only")).toBeVisible();
  await expect(form.getByLabel("Комиссия, %")).toHaveCount(0);
});

test("the accountant does not see Partners", async ({ page, context }) => {
  await asRole(context, "accountant");
  await page.goto("/partners");
  await expect(page.getByTestId("no-access")).toBeVisible();
});

test("an unknown partner shows not found", async ({ page }) => {
  await openPartners(page, "/partners/unknown");
  await expect(page.getByTestId("partner-not-found")).toBeVisible();
});
