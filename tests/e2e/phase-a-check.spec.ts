import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "./fixtures";
import { sectionIds } from "../../src/config/sections";
import { canOpenPage, type ShellPage } from "../../src/lib/permissions";

/**
 * A-36: Phase A acceptance run. Every Phase A screen and tab opens in RU and
 * PT-BR without console errors, missing messages or raw message keys, and each
 * role (docs/03_screens.md §8, src/lib/permissions.ts) opens exactly its pages.
 * Runs at 390 px and 1440 px. The owner's phone walk-through is
 * docs/acceptance/phase-a.md.
 */

/** Every i18n namespace; a raw key such as `finance.tabs.pnl` on screen means a missing message. */
const namespaces = readdirSync(join(process.cwd(), "src/i18n/messages/ru")).map((f) =>
  f.replace(/\.json$/, ""),
);
const rawKey = new RegExp(`\\b(${namespaces.join("|")})\\.[a-z][a-zA-Z]+\\b`);

/** Owner screens of Phase A, grouped so the groups run in parallel. */
const ownerScreens: Record<string, readonly string[]> = {
  "goals and orders": [
    "/goals",
    "/goals/plan",
    "/goals/review",
    "/goals/first-steps",
    "/orders",
    "/orders/new",
    "/orders?tab=clients",
    "/orders?tab=cases",
    "/orders?tab=price-test",
    "/orders?tab=follow-ups",
    "/orders/quote/0151",
  ],
  "jobs, finance and team": [
    "/jobs",
    "/jobs?tab=map",
    "/jobs?tab=stock",
    "/jobs/j-0145",
    "/finance",
    "/finance?tab=ledger",
    "/finance?tab=pnl",
    "/finance?tab=payouts",
    "/finance?tab=taxes",
    "/finance?tab=pix",
    "/finance?tab=accountant",
    "/team",
    "/team/installer-1",
  ],
  "marketing, metrics and social": [
    "/marketing",
    "/metrics",
    "/metrics?tab=channels",
    "/metrics?tab=unit",
    "/metrics?tab=alerts",
    "/metrics?tab=experiments",
    "/social",
    "/social?tab=compose",
    "/social?tab=stats",
    "/partner-panel",
  ],
  "partners, mailing and reports": [
    "/partners",
    "/partners/studio-linha",
    "/mailing",
    "/mailing?tab=queue",
    "/mailing?tab=log",
    "/reports",
    "/reports?tab=builder",
    "/reports?tab=ai-usage",
  ],
  settings: [
    "/settings/company",
    "/settings/users",
    "/settings/ai",
    "/settings/integrations",
    "/settings/marketing",
    "/settings/server",
    "/settings/backups",
  ],
  "installer app and screens outside the shell": [
    "/m",
    "/m/agenda",
    "/m/mapa",
    "/m/estoque",
    "/m/perfil",
    "/login",
    "/login/2fa",
    "/reset",
    "/offline",
  ],
};

async function asPerson(context: BrowserContext, role: string, locale: "ru" | "pt-BR" = "ru", personId = "") {
  await context.addInitScript(
    ([r, p]) => {
      window.localStorage.setItem("cp:demo-role", r);
      if (p) window.localStorage.setItem("cp:demo-person", p);
    },
    [role, personId] as const,
  );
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
  await expect(page.locator("body")).toBeVisible();
  // No screen may stay on its loading skeleton.
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0);
}

for (const locale of ["ru", "pt-BR"] as const) {
  for (const [group, paths] of Object.entries(ownerScreens)) {
    test(`${group} open in ${locale} without errors or raw keys`, async ({ page, context }) => {
      await asPerson(context, "owner", locale);
      const errors = collectErrors(page);
      for (const path of paths) {
        await open(page, path);
        await expect(page.getByTestId("no-access"), `${path} is closed to the owner`).toHaveCount(0);
        const text = await page.locator("body").innerText();
        expect(text, `${path} shows a raw message key`).not.toMatch(rawKey);
        expect(text, `${path} has missing messages`).not.toContain("MISSING_MESSAGE");
      }
      expect(errors).toEqual([]);
    });
  }
}

/** Shell pages and their addresses. */
const shellPages: readonly ShellPage[] = [...sectionIds, "partner-panel", "settings"];
const pathOf = (p: ShellPage) => (p === "settings" ? "/settings/company" : `/${p}`);

const people = [
  { name: "manager", role: "manager", personId: "", work: [] },
  { name: "accountant", role: "accountant", personId: "", work: [] },
  { name: "ads contractor", role: "contractor", personId: "contractor-ads", work: ["ads"] },
  { name: "content contractor", role: "contractor", personId: "contractor-content", work: ["content"] },
] as const;

for (const person of people) {
  test(`the ${person.name} opens exactly the pages of the role matrix`, async ({ page, context }) => {
    await asPerson(context, person.role, "ru", person.personId);
    const errors = collectErrors(page);
    for (const p of shellPages) {
      await open(page, pathOf(p));
      const noAccess = page.getByTestId("no-access");
      if (canOpenPage(person.role, p, person.work)) {
        await expect(noAccess, `${person.name} should open ${p}`).toHaveCount(0);
      } else {
        await expect(noAccess, `${person.name} should not open ${p}`).toBeVisible();
      }
    }
    // Only the owner and the accountant see company cash.
    await open(page, "/goals");
    const cash = page.getByLabel("Касса");
    if (person.role === "accountant") await expect(cash).toBeVisible();
    else await expect(cash).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("the installer's phone app shows only the installer's own figures", async ({ page, context }) => {
  await asPerson(context, "installer");
  const errors = collectErrors(page);
  for (const path of ["/m", "/m/agenda", "/m/mapa", "/m/estoque", "/m/perfil"]) {
    await open(page, path);
    const text = await page.locator("body").innerText();
    expect(text, `${path} shows company cash`).not.toContain("R$ 8.430");
    expect(text, `${path} shows the week revenue`).not.toContain("R$ 4.870");
  }
  expect(errors).toEqual([]);
});
