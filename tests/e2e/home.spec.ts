import { expect, test, type BrowserContext, type Page } from "./fixtures";

/** H-01: Home, the summary left of Goals. Runs at 390 px and 1440 px on the demo set. */

async function asRole(context: BrowserContext, role: string) {
  await context.addInitScript((r) => window.localStorage.setItem("cp:demo-role", r), role);
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width;
  await page.screenshot({ path: `test-results/screens/home-${name}-${width}.png`, fullPage: true });
}

test("the owner sees what needs him, the money, the day and the sprint", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/home");
  const alerts = page.getByTestId("home-alerts");
  await expect(alerts.getByRole("link")).toHaveCount(5);
  await expect(alerts.getByRole("link").first()).toContainText("1 кейс ждёт ответа дольше срока");
  await expect(alerts.locator('[data-kind="unmatchedPix"]')).toContainText("R$ 826");
  const kpis = page.getByTestId("home-kpis");
  await expect(kpis).toContainText("R$ 8.430");
  await expect(kpis).toContainText("прибыль R$ 3.180");
  await expect(kpis).toContainText("5 из 14 · цель 25%");
  await expect(page.getByTestId("home-jobs").getByRole("listitem")).toHaveCount(3);
  await expect(page.getByTestId("home-jobs")).toContainText("Завтра 2 монтажа.");
  await expect(page.getByTestId("home-sprint")).toContainText("12 из 60");
  await expect(page.getByTestId("home-tasks")).toContainText("Готово 1 из 3");
  // Nothing sticks out sideways on a phone.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await shoot(page, "owner");
  expect(errors).toEqual([]);
});

test("Home stands left of Goals and comes back from any section", async ({ page, viewport }) => {
  const phone = (viewport?.width ?? 0) < 768;
  await page.goto("/orders");
  const nav = page.getByRole("navigation", { name: phone ? "Нижняя навигация" : "Разделы" });
  await expect(nav.getByRole("link").nth(0)).toHaveAccessibleName("Домой");
  await expect(nav.getByRole("link").nth(1)).toHaveAccessibleName("Цели");
  if (phone) {
    // Six buttons share the bar; each keeps a thumb-sized target inside the screen.
    for (const button of await nav.locator("a, button").all()) {
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport!.width);
    }
  }
  await nav.getByRole("link", { name: "Домой" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(nav.getByRole("link", { name: "Домой" })).toHaveAttribute("aria-current", "page");
});

test("an alert opens the place where it is settled", async ({ page }) => {
  await page.goto("/home");
  await page.getByTestId("home-alerts").locator('[data-kind="unmatchedPix"]').click();
  await expect(page).toHaveURL(/\/finance\?tab=pix$/);
});

test("the manager's Home has no money of the company", async ({ page, context }) => {
  await asRole(context, "manager");
  await page.goto("/home");
  await expect(page.getByTestId("home-jobs")).toBeVisible();
  await expect(page.locator('[data-kind="unmatchedPix"]')).toHaveCount(0);
  const text = await page.getByTestId("home-screen").innerText();
  for (const word of ["R$ 8.430", "прибыль", "Касса", "R$ 840"]) expect(text).not.toContain(word);
  await shoot(page, "manager");
});

for (const role of ["accountant", "contractor"]) {
  test(`the ${role} keeps their own first page`, async ({ page, context }) => {
    await asRole(context, role);
    await page.goto("/home");
    await expect(page.getByTestId("no-access")).toBeVisible();
    await expect(page.getByTestId("home-screen")).toHaveCount(0);
  });
}

test("Portuguese", async ({ page, context }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "pt-BR", url: "http://localhost:3100" }]);
  await page.goto("/home");
  await expect(page.getByTestId("home-alerts")).toContainText("Precisa de atenção");
  await expect(page.getByTestId("home-jobs")).toContainText("Amanhã: 2 serviços.");
  await shoot(page, "pt");
});
