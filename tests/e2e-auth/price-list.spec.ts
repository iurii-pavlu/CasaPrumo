import { existsSync } from "node:fs";
import { Client } from "pg";
import { expect, test, type Page } from "../e2e/fixtures";
import { E2E_PASSWORD } from "./global-setup";
import { passSecondFactor } from "./two-factor";

/**
 * B-48b on the real database (`CP_DATA_SOURCE=db`): the owner changes the price list in Settings →
 * Компания. A zero price is refused on its field; a new price and a service taken off sale are
 * saved, shown after the page reloads the list, and journalled. The service rows are put back in
 * `finally` so the other specs price with the seed's values.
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

interface Row {
  code: string;
  base_price_cents: number;
  b2b_price_cents: number;
  consumables_est_cents: number;
  active: boolean;
}

async function shoot(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `test-results/screens/b48b-${name}-${width}.png`, fullPage: true });
}

test("owner: price list changes are saved and journalled", async ({ page, context }, info) => {
  test.skip(
    info.project.name !== "desktop-1440",
    "signs in as the owner once; the 390 px look is taken below",
  );
  const before = await withOwnerDb(async (db) => {
    const { rows } = await db.query<Row>(
      "select code, base_price_cents, b2b_price_cents, consumables_est_cents, active from services where code in ('tv-hidden-cable', 'furniture-assembly')",
    );
    return rows;
  });
  try {
    // Its own client address, so this sign-in shares no rate-limit window with the other specs.
    await context.setExtraHTTPHeaders({ "x-forwarded-for": "203.0.113.49" });
    await page.goto("/login");
    await page.getByLabel("E-mail").fill(OWNER);
    await page.getByLabel("Пароль").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await passSecondFactor(page, OWNER);
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto("/settings/company");
    const card = page.getByTestId("company-prices");
    await expect(card).toContainText("Расходники");
    await card.getByRole("button", { name: "Изменить цены" }).click();

    const tvBase = card.getByLabel("База: Монтаж ТВ со скрытой укладкой кабеля");
    await tvBase.fill("0");
    await card.getByRole("button", { name: "Сохранить" }).click();
    await expect(card.getByText("Введите сумму, например 750 или 750,50")).toBeVisible();
    await shoot(page, "prices-error");

    await tvBase.fill("395");
    await card.getByLabel("Расходники: Монтаж ТВ со скрытой укладкой кабеля").fill("0");
    await card.getByLabel("В продаже: Сборка шкафа").uncheck();
    await card.getByRole("button", { name: "Сохранить" }).click();
    await expect(page.getByText("Прайс сохранён: 2 услуги")).toBeVisible();
    await expect(card).toContainText("R$ 395");
    // A consumables estimate of R$ 0 reads as not counted yet, not as materials that cost nothing.
    await expect(card).toContainText("не посчитаны");
    await expect(page.getByTestId("company-prices-off-sale")).toContainText("Сборка шкафа");
    await shoot(page, "prices");

    const journal = await withOwnerDb(async (db) => {
      const { rows } = await db.query<{ summary_ru: string }>(
        "select summary_ru from audit_events where section = 'settings' and entity_type = 'service' order by seq desc limit 2",
      );
      return rows.map((r) => r.summary_ru).sort();
    });
    expect(journal).toEqual([
      "Прайс, «Монтаж ТВ со скрытой укладкой кабеля»: цена R$ 380,00 → R$ 395,00; расходники R$ 15,00 → R$ 0,00",
      "Прайс, «Сборка шкафа»: снята с продажи",
    ]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await card.getByRole("button", { name: "Изменить цены" }).click();
    await expect(card.getByLabel("База: Монтаж ТВ со скрытой укладкой кабеля")).toHaveValue("395");
    await shoot(page, "prices-form");
  } finally {
    await withOwnerDb(async (db) => {
      for (const r of before)
        await db.query(
          "update services set base_price_cents = $2, b2b_price_cents = $3, consumables_est_cents = $4, active = $5 where code = $1",
          [r.code, r.base_price_cents, r.b2b_price_cents, r.consumables_est_cents, r.active],
        );
    });
  }
});
