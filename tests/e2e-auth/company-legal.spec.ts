import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-48a on the real database (`CP_DATA_SOURCE=db`): the owner edits «Реквизиты» in Settings →
 * Компания. A CNPJ with wrong check digits is refused on its field; a right one is saved, shown
 * with its dots, survives a reload and is journalled. The setting is removed in `finally` so the
 * other specs see the defaults.
 */

const DB_PORT = Number(process.env.AUTH_E2E_DB_PORT ?? 3102);
const OWNER = "iurii@casaprumo.example";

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

const reset = () => withOwnerDb((db) => db.query("delete from settings where key = 'company.legal'"));

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b48a-${name}-${width}.png`, fullPage: true });
}

test("owner: legal data with a checked CNPJ is saved and journalled", async ({ page, context }, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  await reset();
  try {
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.48" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto("/settings/company");
    const card = page.getByTestId("company-legal");
    await expect(card).toContainText("не указан");
    await expect(card).toContainText("Пустые поля не печатаются");
    await card.getByRole("button", { name: "Изменить" }).click();

    await card.getByLabel("Юридическое название").fill("Casa Prumo Instalações Ltda");
    await card.getByLabel("CNPJ").fill("11.222.333/0001-82");
    await card.getByRole("button", { name: "Сохранить" }).click();
    await expect(card.getByText("CNPJ не прошёл проверку контрольных цифр")).toBeVisible();
    await shoot(page, "legal-error");

    await card.getByLabel("CNPJ").fill("11222333000181");
    await card.getByRole("button", { name: "Сохранить" }).click();
    await expect(page.getByText("Реквизиты сохранены")).toBeVisible();
    await expect(card).toContainText("11.222.333/0001-81");
    await expect(card).toContainText("Casa Prumo Instalações Ltda");

    await page.reload();
    await expect(card).toContainText("11.222.333/0001-81");
    await shoot(page, "legal");

    const journal = await withOwnerDb(async (db) => {
      const { rows } = await db.query<{ summary_ru: string }>(
        "select summary_ru from audit_events where section = 'settings' and entity_id = 'company.legal' order by seq desc limit 1",
      );
      return rows[0]?.summary_ru ?? "";
    });
    expect(journal).toContain(
      "Реквизиты компании изменены: юридическое название: — → Casa Prumo Instalações Ltda",
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await card.getByRole("button", { name: "Изменить" }).click();
    await expect(card.getByLabel("CNPJ")).toHaveValue("11.222.333/0001-81");
    await shoot(page, "legal-form");
  } finally {
    await reset();
  }
});
