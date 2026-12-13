import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/** A-34: contractor panel (S-25). The contractor sees own campaigns only, no clients, no company finance. */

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

async function openPanel(page: Page) {
  await page.goto("/partner-panel");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("contractor-panel")).toBeVisible();
}

/** Saved under test-results/screens for the PR (CI uploads the folder). */
async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/contractor-${name}-${width}.png`, fullPage: true });
}

test("the contractor sees own campaigns, KPIs and tasks, and no client or company money", async ({
  page,
  context,
}) => {
  const errors = collectErrors(page);
  await asRole(context, "contractor");
  await openPanel(page);
  await expect(page.getByTestId("section-title")).toHaveText("Панель подрядчика");
  await expect(page.getByTestId("contractor-name")).toHaveText("Фрилансер по рекламе: ваши кампании");
  await expect(page.getByTestId("contractor-kpi-spend")).toContainText("R$ 600");
  await expect(page.getByTestId("contractor-kpi-leads")).toContainText("10");
  await expect(page.getByTestId("contractor-kpi-revenue")).toContainText("R$ 1.960");
  await expect(page.getByTestId("contractor-kpi-cac")).toContainText("R$ 300");
  await expect(page.getByTestId("contractor-kpi-roas")).toContainText("3,3");
  const campaigns = page.getByTestId("contractor-campaigns");
  for (const code of ["IG03", "IG02", "GA01", "IG04", "GA02"]) await expect(campaigns).toContainText(code);
  await expect(page.getByTestId("contractor-task-t6")).toBeVisible();
  await expect(page.getByTestId("contractor-preview-note")).toHaveCount(0);

  const body = page.locator("body");
  for (const text of ["Marcos", "Beatriz", "+55", "R$ 8.430"]) await expect(body).not.toContainText(text);
  await shoot(page, "panel");

  const download = page.waitForEvent("download");
  await page.getByTestId("contractor-download").click();
  expect((await download).suggestedFilename()).toBe(
    "casa-prumo-contractor-contractor-ads-2026-11-30-2026-12-06-all.csv",
  );
  expect(errors).toEqual([]);
});

test("the contractor panel follows the city tabs", async ({ page, context }) => {
  await asRole(context, "contractor");
  await openPanel(page);
  await page.getByRole("button", { name: "Балнеариу-Камбориу", exact: true }).click();
  const campaigns = page.getByTestId("contractor-campaigns");
  await expect(campaigns).toContainText("IG04");
  await expect(campaigns).not.toContainText("IG03");
  await expect(page.getByTestId("contractor-kpi-spend")).toContainText("R$ 300");
});

test("the contractor cannot open Marketing, Metrics, Orders or Finance", async ({ page, context }) => {
  await asRole(context, "contractor");
  for (const path of ["/marketing", "/metrics", "/orders", "/finance", "/reports"]) {
    await page.goto(path);
    await expect(page.getByTestId("no-access"), path).toBeVisible();
  }
  await page.goto("/goals");
  await expect(page.getByTestId("task-t6")).toBeVisible();
  await expect(page.getByTestId("task-t1")).toHaveCount(0);
});

test("the owner opens a preview of the panel from Marketing; the manager has no panel", async ({
  page,
  context,
}) => {
  await page.goto("/marketing");
  await page.getByTestId("open-contractor-panel").click();
  await expect(page.getByTestId("contractor-panel")).toBeVisible();
  await expect(page.getByTestId("contractor-preview-note")).toBeVisible();
  await expect(page.getByTestId("contractor-name")).toHaveText("Панель подрядчика: Фрилансер по рекламе");
  await shoot(page, "owner-preview");

  await asRole(context, "manager");
  await page.goto("/partner-panel");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await page.goto("/marketing");
  await expect(page.getByTestId("city-card")).toBeVisible();
  await expect(page.getByTestId("open-contractor-panel")).toHaveCount(0);
});
