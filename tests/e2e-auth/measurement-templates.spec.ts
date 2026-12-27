import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * C-06 on the real database (`CP_DATA_SOURCE=db`): the owner renames a field, adds one and moves
 * it in Settings → Компания → «Шаблоны замеров»; the list is stored as the next version of the
 * setting and journalled. The setting is taken away again in `finally`.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";
const KEY = "measurements.templates";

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

async function shoot(page: Page) {
  const width = page.viewportSize()?.width ?? 0;
  await page
    .getByTestId("company-measurements")
    .screenshot({ path: `test-results/screens/c06-measurement-templates-${width}.png` });
}

test("owner: the fields measured for a TV mount", async ({ page, context }, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  try {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.106" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto("/settings/company");
    const card = page.getByTestId("company-measurements");
    await expect(card).toContainText("Это начальный список");
    await expect(card.getByRole("button", { name: "Шторы и жалюзи" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await card.getByRole("button", { name: "Крепление ТВ" }).click();
    const fields = card.getByTestId("measurement-field");
    await expect(fields).toHaveCount(7);
    await fields.first().getByLabel("Название по-русски").fill("Вся стена");

    await card.getByRole("button", { name: "Добавить поле" }).click();
    await expect(fields).toHaveCount(8);
    await fields.last().getByLabel("Название по-русски").fill("Высота розетки");
    // The Portuguese name is missing: the installers may read either language, so both are needed.
    await card.getByRole("button", { name: "Сохранить" }).click();
    await expect(fields.last().getByText("Заполните название")).toBeVisible();
    await fields.last().getByLabel("Название по-португальски").fill("Altura da tomada");
    await fields.last().getByLabel("Единица").selectOption("mm");
    await card.getByRole("button", { name: "Выше: Высота розетки" }).click();
    await expect(fields.nth(6).getByLabel("Название по-русски")).toHaveValue("Высота розетки");
    await card.getByRole("button", { name: "Сохранить" }).click();
    await expect(page.getByText("Шаблоны замеров сохранены")).toBeVisible();
    await expect(card).not.toContainText("Это начальный список");

    const stored = await withOwnerDb(async (db) => {
      const setting = await db.query<{ value: Record<string, unknown[]>; version: number }>(
        "select value, version from settings where key = $1 order by version desc limit 1",
        [KEY],
      );
      const entry = await db.query<{ summary_ru: string }>(
        "select summary_ru from audit_events where section = 'settings' and entity_id = $1 order by seq desc limit 1",
        [KEY],
      );
      return { ...setting.rows[0], summary: entry.rows[0]?.summary_ru };
    });
    expect(stored.version).toBe(1);
    expect(stored.value.tv_mount[6]).toEqual({
      key: "altura-da-tomada",
      labelRu: "Высота розетки",
      labelPt: "Altura da tomada",
      unit: "mm",
    });
    expect(stored.summary).toContain("«Ширина стены» → «Вся стена»");
    expect(stored.summary).toContain("добавлено «Высота розетки» (мм)");

    await card.getByRole("button", { name: "Крепление ТВ" }).click();
    await shoot(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/settings/company");
    await expect(card).toBeVisible();
    // Nothing sticks out of the phone's screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shoot(page);
  } finally {
    await withOwnerDb((db) => db.query("delete from settings where key = $1", [KEY]));
  }
});
