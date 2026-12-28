import { expect, test, type BrowserContext, type Page } from "./fixtures";

/**
 * A-18: slice A1 check. Every A1 screen opens in both languages without
 * errors or raw message keys, and each role sees only its screens
 * (docs/03_screens.md §8). Runs at 390 px and 1440 px.
 */
const ownerScreens = ["/goals", "/orders", "/orders/quote/0151", "/marketing", "/metrics"] as const;
const installerScreens = ["/m", "/m/agenda", "/m/mapa", "/m/estoque", "/m/perfil"] as const;
const rawKey =
  /\b(common|shell|blocks|goals|orders|quote|installer|installerChat|marketing|metrics)\.[a-zA-Z]+/;

async function asRole(context: BrowserContext, role: string, locale: "ru" | "pt-BR" = "ru") {
  await context.addInitScript((r) => window.localStorage.setItem("cp:demo-role", r), role);
  await context.addCookies([{ name: "NEXT_LOCALE", value: locale, url: "http://localhost:3100" }]);
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("main").first()).toBeVisible();
  // No screen may stay on its loading skeleton.
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

for (const locale of ["ru", "pt-BR"] as const) {
  test(`all A1 screens open in ${locale} without errors or raw keys`, async ({ page, context }) => {
    await asRole(context, "owner", locale);
    const errors = collectErrors(page);
    for (const path of [...ownerScreens, ...installerScreens]) {
      await open(page, path);
      const text = await page.locator("body").innerText();
      expect(text, `${path} shows a raw message key`).not.toMatch(rawKey);
      expect(text, `${path} has missing messages`).not.toContain("MISSING_MESSAGE");
    }
    expect(errors).toEqual([]);
  });
}

test("the owner sees every A1 screen and the cash", async ({ page, context }) => {
  await asRole(context, "owner");
  for (const path of ownerScreens) {
    await open(page, path);
    await expect(page.getByTestId("no-access")).toHaveCount(0);
  }
  await expect(page.getByLabel("Касса")).toContainText("R$ 8.430");
});

test("the manager sees the A1 work screens but no money", async ({ page, context }) => {
  await asRole(context, "manager");
  for (const path of ["/goals", "/orders", "/marketing", "/metrics"]) {
    await open(page, path);
    await expect(page.getByTestId("no-access")).toHaveCount(0);
  }
  await expect(page.getByLabel("Касса")).toHaveCount(0);
  await open(page, "/finance");
  await expect(page.getByTestId("no-access")).toBeVisible();
});

test("the contractor sees Goals and the own panel only", async ({ page, context }) => {
  await asRole(context, "contractor");
  for (const path of ["/goals", "/partner-panel"]) {
    await open(page, path);
    await expect(page.getByTestId("no-access")).toHaveCount(0);
  }
  for (const path of ["/orders", "/marketing", "/metrics"]) {
    await open(page, path);
    await expect(page.getByTestId("no-access")).toBeVisible();
  }
});

test("the accountant sees none of the A1 sales screens", async ({ page, context }) => {
  await asRole(context, "accountant");
  for (const path of ["/goals", "/orders", "/marketing", "/metrics"]) {
    await open(page, path);
    await expect(page.getByTestId("no-access")).toBeVisible();
  }
});

test("the installer app shows only the installer's own figures", async ({ page, context }) => {
  await asRole(context, "installer");
  for (const path of installerScreens) {
    await open(page, path);
    const text = await page.locator("body").innerText();
    expect(text, `${path} shows company cash`).not.toContain("R$ 8.430");
  }
});
